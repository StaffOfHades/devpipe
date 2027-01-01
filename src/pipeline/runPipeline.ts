import { UsageLimitReachedError } from "../agent/claudeCli.js";
import {
  installRunInterruptListeners,
  interruptExitCode,
  interruptedRunOutcome,
  letPendingSignalArrive,
  RunInterruptedError,
} from "../platform/runInterruption.js";
import { type ComplexityTier, classifyRequirementsComplexity, classifyTaskComplexity, isComplexityTier } from "../routing/router.js";
import { type RoutingDecision, recordedFirstRatingTier, routerInputForRun } from "../routing/routerInput.js";
import { askTicketSummary as askTicketSummaryModel, ticketSummaryStepName } from "../routing/ticketSummary.js";
import { applyApprovedRouteTier, resolveComplexityTier } from "../routing/tierResolution.js";
import { appendRunLogEntry, type RunLogTicketContext } from "../run/runLog.js";
import { complexityFileName } from "../specification/specFileNames.js";
import { readSpecArtifact } from "../specification/specRepository.js";
import type { StageRunResult } from "../stage/stageSession.js";
import type { RunCollaborators, TicketContextRecord } from "../tracker/tracker.js";
import { recordedBaseCommitSha } from "./baseCommit.js";
import { grantAfterCapHalt } from "./edgeRecord.js";
import {
  haltManualStagesOnUsageLimit,
  haltPipeline,
  haltWithResumeCommand,
  persistentResumeFlagsOf,
  resumeCommand,
  usageLimitHaltDetail,
} from "./halt.js";
import type { PipelineNodeName } from "./nodes.js";
import { nextSpecDirectoryName, type RunStartContext, type RunStepTracker, runLogLineFor, startRun } from "./runStart.js";
import { runTicketSummaryStep } from "./ticketSummaryStep.js";
import { type RunContext, runTransitionTable } from "./transitionInterpreter.js";
import {
  listedRunHonorsRetryContext,
  listedStagesRefusal,
  pipelineTransitionTable,
  startNodeRefusal,
  type UncheckedTransitionRow,
} from "./transitionTable.js";
import { invalidValidationCommands, readLoopBackRunCap } from "./validation.js";

// What the command line asks of a run: each one a flag.
export interface RunInvocationOptions {
  onlyStages?: string[];
  resumeSpecDirectoryName?: string;
  startNode?: PipelineNodeName;
  interactiveEnabled?: boolean;
  worktreeEnabled?: boolean;
  publishTicketOverride?: boolean;
  implementModelOverride?: string;
  retryContextFileName?: string;
  // --route-tier: the human's answer to a held second rating. Recorded in complexity.md, so it
  // is never threaded into later resume commands.
  approvedRouteTier?: ComplexityTier;
}

// What --issue brings: index.ts fetches the ticket and hands its rendering over.
export interface RunTicketOptions {
  issueReference?: string;
  issueMarkdown?: string;
  issueExtrasMarkdown?: string;
  // Built from the fetched ticket (specs/0031): the summary trigger and cap counts.
  ticketContextRecord?: TicketContextRecord;
}

// Replaced only by tests and the eval harness; a real run takes every default.
export interface RunSeamOptions {
  // The summary step's trigger, outcomes and halt are what tests pin, at zero tokens.
  askTicketSummary?: typeof askTicketSummaryModel;
  // Stand-in implementations of the two contracts, in place of the project's own forge and tracker.
  collaborators?: RunCollaborators;
  // The eval harness (specs/0021): a stage eval runs at one fixed tier so a failure points at
  // the stage, never at the router's choice that run.
  pinnedComplexityTier?: ComplexityTier;
  // The first and second router calls (specs/0032).
  classifyTask?: typeof classifyTaskComplexity;
  classifyRequirements?: typeof classifyRequirementsComplexity;
  // Later by named workflows (#18): the rows the interpreter runs.
  transitionTable?: readonly UncheckedTransitionRow[];
}

export interface RunPipelineOptions extends RunInvocationOptions, RunTicketOptions, RunSeamOptions {}

export async function runPipeline(
  requestedTaskDescription: string,
  workingDirectory: string,
  runOptions: RunPipelineOptions = {},
): Promise<StageRunResult[]> {
  const {
    onlyStages,
    resumeSpecDirectoryName,
    startNode,
    interactiveEnabled = true,
    worktreeEnabled = true,
    issueMarkdown,
    issueExtrasMarkdown,
    ticketContextRecord,
    askTicketSummary = askTicketSummaryModel,
    issueReference,
    publishTicketOverride,
    implementModelOverride,
    retryContextFileName: resumeRetryContextFileName,
    pinnedComplexityTier,
    collaborators = {},
    classifyTask = classifyTaskComplexity,
    classifyRequirements = classifyRequirementsComplexity,
    approvedRouteTier,
    transitionTable = pipelineTransitionTable,
  } = runOptions;
  // Before the worktree, the router and the run-log line: a run that could only end in a no-op
  // or an unfinishable walk never starts.
  const runShapeRefusal = (onlyStages && listedStagesRefusal(onlyStages)) || (startNode && startNodeRefusal(startNode));
  if (runShapeRefusal) throw new Error(runShapeRefusal);
  const runStartedAt = new Date();
  const specDirectoryName = resumeSpecDirectoryName ?? nextSpecDirectoryName(workingDirectory, requestedTaskDescription);
  const runStepTracker: RunStepTracker = { currentStep: "worktree" };
  const persistentResumeFlags = persistentResumeFlagsOf(issueReference, implementModelOverride);
  // Printed only where the run honors it, so every resume command this invocation prints
  // before its first session is one the CLI accepts and that reads the same failure report.
  const invocationRetryContextFlag =
    resumeRetryContextFileName && (!onlyStages || listedRunHonorsRetryContext(onlyStages))
      ? ` --retry-context ${resumeRetryContextFileName}`
      : "";
  const stageResults: StageRunResult[] = [];
  const escalationEvents: string[] = [];
  let runStart: RunStartContext | undefined;
  // The first rating's tier until the interpreter takes over; from then on runContext holds
  // the tier in force, which the second rating may replace.
  let firstPassComplexityTier: ComplexityTier | undefined;
  let firstComplexityTier: ComplexityTier | undefined;
  let routingDecision: RoutingDecision | undefined;
  let runContext: RunContext | undefined;
  const complexityTierInForce = (): ComplexityTier | undefined => runContext?.complexityTier ?? firstPassComplexityTier;
  let ticketContextLog: RunLogTicketContext | null = null;
  let pipelineOutcome = "error: unknown";
  // A usage limit in the first routing pass resumes where this invocation started; the
  // interpreter moves it to each node it runs.
  const usageLimitResume = {
    resumeNode: startNode ?? ("plan" satisfies PipelineNodeName),
    resumeFlags: persistentResumeFlags + invocationRetryContextFlag,
  };

  // One line per run invocation (specs/0005): the `finally` and the signal listener both
  // end here, and whichever comes first writes it.
  let runLogAppended = false;
  const appendRunLogOnce = (): void => {
    if (runLogAppended) return;
    runLogAppended = true;
    appendRunLogEntry(
      runLogLineFor(
        {
          runStartedAt,
          repositoryPath: workingDirectory,
          specDirectoryName,
          taskDescription: runStart?.taskDescription ?? requestedTaskDescription,
          complexityTier: complexityTierInForce(),
          routingDecision,
          requirementsRoutingDecision: runContext?.requirementsRoutingDecision,
          ticketContextLog,
          resumedFromNode: startNode,
          manualStages: onlyStages,
          escalationEvents,
        },
        pipelineOutcome,
        stageResults,
      ),
    );
  };
  // On a signal the run writes its line and exits at once: no stage teardown, no waiting on
  // the stage session; stage entries finished before the signal are kept.
  const removeRunInterruptListeners = installRunInterruptListeners((signal) => {
    pipelineOutcome = interruptedRunOutcome(signal, runStepTracker.currentStep);
    appendRunLogOnce();
    process.exit(interruptExitCode(signal));
  });

  try {
    const resumed = resumeSpecDirectoryName !== undefined;
    runStart = startRun(
      requestedTaskDescription,
      workingDirectory,
      specDirectoryName,
      {
        worktreeEnabled,
        resumed,
        issueMarkdown,
        issueExtrasMarkdown,
        resumeRetryContextFileName,
      },
      runStepTracker,
    );
    const { executionDirectory, specDirectory, publishArchivePath, taskDescription } = runStart;

    // After startRun, not inside it: the call is async, a usage limit must reach the halting
    // catch below (it needs runStart), and base-commit.md must exist before any halt so the
    // resume finds it. Fresh runs only — a resume never resummarizes or re-checks (AC7).
    if (!resumed && issueMarkdown && ticketContextRecord) {
      const { summaryTriggered, ...capCounts } = ticketContextRecord;
      ticketContextLog = { ...capCounts, summaryOutcome: "not-triggered", summaryRatio: null };
      if (summaryTriggered) {
        runStepTracker.currentStep = ticketSummaryStepName;
        const summaryHalt = await runTicketSummaryStep(
          { issueMarkdown, issueExtrasMarkdown, specDirectory, executionDirectory },
          askTicketSummary,
          ticketContextLog,
          stageResults,
        );
        if (summaryHalt) {
          pipelineOutcome = haltPipeline(summaryHalt.haltReason, summaryHalt.detailLines, specDirectory, "plan", persistentResumeFlags);
          return stageResults;
        }
      }
    }

    // Before the start-of-run halts below: --route-tier is recorded in complexity.md and never
    // threaded into a resume command, so a halt ahead of it would drop the human's approval.
    if (approvedRouteTier !== undefined) applyApprovedRouteTier(specDirectory, approvedRouteTier);

    // specs/0046: the run cap is read once, from the base commit, and the grant a cap halt earned
    // is recorded before anything else can traverse. Both halt before routing and any stage,
    // resuming exactly as this invocation was started. After the ticket summary, never before:
    // that step is fresh-runs-only, so a halt ahead of it would leave the resumed run without
    // issue-summary.md and its run-log ticket context.
    const invocationResumeCommand = resumeCommand(
      specDirectory,
      persistentResumeFlags + invocationRetryContextFlag,
      onlyStages ? `--stages ${onlyStages.join(",")}` : `--from ${startNode ?? "plan"}`,
    );
    const loopBackRunCap = readLoopBackRunCap(executionDirectory, recordedBaseCommitSha(specDirectory));
    if ("invalidRunCapReason" in loopBackRunCap) {
      pipelineOutcome = haltWithResumeCommand(
        loopBackRunCap.invalidRunCapReason,
        [
          "An invalid run cap is never skipped. The run reads .devpipe.json from its base commit when that copy parses: " +
            "fix maximumLoopBacksPerRun there (commit it, then point base-commit.md at that commit or start a new run).",
        ],
        specDirectory,
        invocationResumeCommand,
      );
      return stageResults;
    }
    const invalidCommands = invalidValidationCommands(executionDirectory, recordedBaseCommitSha(specDirectory));
    if (invalidCommands) {
      pipelineOutcome = haltWithResumeCommand(
        invalidCommands.invalidReason,
        [`A validationCommands value that is not a list of strings is never read as an empty gate. ${invalidCommands.fixAdvice}`],
        specDirectory,
        invocationResumeCommand,
      );
      return stageResults;
    }
    const { maximumLoopBacksPerRun } = loopBackRunCap;
    const unreadableEdgeRecord = grantAfterCapHalt(specDirectory, maximumLoopBacksPerRun);
    if (unreadableEdgeRecord) {
      pipelineOutcome = haltWithResumeCommand(
        unreadableEdgeRecord.haltReason,
        unreadableEdgeRecord.detailLines,
        specDirectory,
        invocationResumeCommand,
      );
      return stageResults;
    }

    runStepTracker.currentStep = "route";
    routingDecision = await resolveComplexityTier(
      routerInputForRun(taskDescription, specDirectory),
      executionDirectory,
      specDirectory,
      stageResults,
      pinnedComplexityTier,
      classifyTask,
    );
    firstPassComplexityTier = routingDecision.complexityTier;
    const recordedFirstTier = recordedFirstRatingTier(readSpecArtifact(specDirectory, complexityFileName));
    firstComplexityTier = isComplexityTier(recordedFirstTier) ? recordedFirstTier : firstPassComplexityTier;

    runContext = {
      specDirectory,
      executionDirectory,
      repositoryPath: workingDirectory,
      taskDescription,
      startNode: startNode ?? "plan",
      complexityTier: firstPassComplexityTier,
      stageResults,
      runStepTracker,
      maximumLoopBacksPerRun,
      listedStages: onlyStages,
      interactiveEnabled,
      issueReference,
      publishTicketOverride,
      implementModelOverride,
      retryContextFileName: resumeRetryContextFileName,
      collaborators,
      publishArchivePath,
      specDirectoryName,
      pinnedComplexityTier,
      classifyRequirements,
      escalationEvents,
      usageLimitResume,
    };
    pipelineOutcome = await runTransitionTable(transitionTable, onlyStages ? "stages" : "full", runContext);
    return stageResults;
  } catch (pipelineError) {
    if (pipelineError instanceof RunInterruptedError) {
      pipelineOutcome = interruptedRunOutcome(pipelineError.signal, runStepTracker.currentStep);
      throw pipelineError;
    }
    const errorMessage = pipelineError instanceof Error ? pipelineError.message : String(pipelineError);
    // Start-up failures (a setup command appends its output) keep only the first line;
    // errors after start-up log their full message as before.
    if (runStart === undefined) {
      pipelineOutcome = `error: ${errorMessage.split("\n")[0]}`;
      throw pipelineError;
    }
    const { specDirectory } = runStart;
    if (pipelineError instanceof UsageLimitReachedError) {
      stageResults.push({
        stageName: pipelineError.stageName,
        modelIdentifier: pipelineError.modelIdentifier,
        interactive: false,
        costUsd: pipelineError.partialCostUsd,
        durationMs: 0,
        numTurns: 0,
        resultText: "",
      });
      pipelineOutcome = onlyStages
        ? haltManualStagesOnUsageLimit(pipelineError, onlyStages, specDirectory, usageLimitResume.resumeFlags)
        : haltPipeline(
            pipelineError.message,
            [usageLimitHaltDetail],
            specDirectory,
            usageLimitResume.resumeNode,
            usageLimitResume.resumeFlags,
          );
      return stageResults;
    }
    pipelineOutcome = `error: ${errorMessage}`;
    throw pipelineError;
  } finally {
    // A signal that landed during synchronous work (a sync child, a query() child killed by
    // the same Ctrl+C) is still pending here; with the listeners removed below it would be
    // lost and the run would log `completed` or a halt. Letting it arrive first records the
    // run as interrupted on every path, returns included.
    await letPendingSignalArrive();
    const complexityTier = complexityTierInForce();
    if (complexityTier !== undefined) {
      const firstTierNote =
        firstComplexityTier !== undefined && firstComplexityTier !== complexityTier ? ` (first ${firstComplexityTier})` : "";
      console.log(
        `\nroute: tier ${complexityTier}${firstTierNote}; escalations: ` +
          `${escalationEvents.length > 0 ? escalationEvents.join(", ") : "none"}`,
      );
    }
    // Written before the listeners go: with none left, a signal takes Node's default exit.
    appendRunLogOnce();
    removeRunInterruptListeners();
  }
}
