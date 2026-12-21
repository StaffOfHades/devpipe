import { join } from "node:path";
import { stageDefinitionByName } from "../stage/stages.js";
import { formatStageBanner } from "../platform/terminal.js";
import { UsageLimitReachedError } from "../agent/claudeCli.js";
import {
  classifyRequirementsComplexity,
  classifyTaskComplexity,
  isComplexityTier,
  modelForStageAtTier,
  requirementsRoutingStepName,
  resolveRetryStep,
  parseComplexityTier,
  type ComplexityTier,
} from "../routing/router.js";
import type { StageRunResult } from "../stage/stageSession.js";
import { readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";
import { appendRunLogEntry, type RunLogTicketContext } from "../run/runLog.js";
import {
  installRunInterruptListeners,
  interruptedRunOutcome,
  interruptExitCode,
  letPendingSignalArrive,
  RunInterruptedError,
} from "../platform/runInterruption.js";
import { recordedFirstRatingTier, routerInputForRun, type RoutingDecision } from "../routing/routerInput.js";
import {
  complexityFileName,
  reviewFileName,
  validationFileName,
  webResearchFileName,
} from "../specification/specFileNames.js";
import { extractMarkerLines } from "../specification/specMarkers.js";
import type { RunCollaborators, TicketContextRecord } from "../tracker/tracker.js";
import { askTicketSummary as askTicketSummaryModel, ticketSummaryStepName } from "../routing/ticketSummary.js";
import { type LoopBackEdgeName, type PipelineNodeName, pipelineNodeNames, nodeAfter, webResearchEdgeFrom } from "./nodes.js";
import { grantAfterCapHalt, loopBackAllowance, loopBackDecision, recordLoopBackTraversal } from "./edgeRecord.js";
import { recordedBaseCommitSha } from "./baseCommit.js";
import { stageSessionPrompt } from "./stagePrompt.js";
import {
  nextSpecDirectoryName,
  type RunStepTracker,
  type RunStartContext,
  startRun,
  runLogLineFor,
} from "./runStart.js";
import { normalizedFailureReport, readLoopBackRunCap, runValidationNode, worktreeFingerprint } from "./validation.js";
import { stageSkippedAtTier, announceTrivialTierSkip } from "./tierSkip.js";
import { nodeEntryHaltDecision, nodeExitHaltDecision, webQuestionDocuments, unansweredWebQuestions } from "./gates.js";
import { stageRunsInteractively, type StageLocation, runAgentNode } from "./agentNode.js";
import { publishAfterMergeRequest, publishOrDeferTicketNote } from "./publishStep.js";
import { issueResumeFlagsOf, haltPipeline, haltWithResumeCommand, resumeCommand, usageLimitHaltDetail } from "./halt.js";
import { implementResumeFlagsAfterPreemptedReviewEdge, reviewGateBeforeVerdictEdge } from "./reviewGate.js";
import { haltManualStagesOnUsageLimit, runManualStageSequence } from "./manualStages.js";
import { runTicketSummaryStep } from "./ticketSummaryStep.js";
import {
  resolveComplexityTier,
  type RequirementsRoutingHalt,
  requirementsRoutingState,
  applyApprovedRouteTier,
  resolveRequirementsTier,
} from "../routing/tierResolution.js";

export interface RunPipelineOptions {
  onlyStages?: string[];
  resumeSpecDirectoryName?: string;
  startNode?: PipelineNodeName;
  interactiveEnabled?: boolean;
  worktreeEnabled?: boolean;
  issueMarkdown?: string;
  issueExtrasMarkdown?: string;
  // Built by index.ts from the fetched ticket (specs/0031): the summary trigger and cap counts.
  ticketContextRecord?: TicketContextRecord;
  // Replaced only by tests, like the router's classifier: the step's trigger, outcomes and
  // halt are what they pin, at zero tokens.
  askTicketSummary?: typeof askTicketSummaryModel;
  issueReference?: string;
  publishTicketOverride?: boolean;
  implementModelOverride?: string;
  retryContextFileName?: string;
  // Replaced only by tests: stand-in implementations of the two contracts, in place of the
  // project's own forge and tracker.
  collaborators?: RunCollaborators;
  // Set only by the eval harness (specs/0021): a stage eval runs at one fixed tier so a
  // failure points at the stage, never at the router's choice that run.
  pinnedComplexityTier?: ComplexityTier;
  // Replaced only by tests: the first and second router calls (specs/0032).
  classifyTask?: typeof classifyTaskComplexity;
  classifyRequirements?: typeof classifyRequirementsComplexity;
  // --route-tier: the human's answer to a held second rating. Recorded in complexity.md, so it
  // is never threaded into later resume commands.
  approvedRouteTier?: ComplexityTier;
}

// The NEEDS-WEB cap halt's way past the round is a resume after the emitter, which skips the
// emitter's exit gate: offered only when that gate would pass. Otherwise the gate's own lines
// are shown and only the printed resume, rerunning the emitter and so its gate, remains.
function skipWebResearchRoundLines(emitterNode: PipelineNodeName, executionDirectory: string, specDirectory: string): string[] {
  const nodeAfterEmitter = nodeAfter[emitterNode];
  if (nodeAfterEmitter === undefined) return [];
  const emitterExitHalt = nodeExitHaltDecision(emitterNode, executionDirectory, specDirectory);
  if (emitterExitHalt === undefined) {
    return [`To skip the round instead, resolve these lines by hand and resume --from ${nodeAfterEmitter}.`];
  }
  return [
    `Also ${emitterExitHalt.haltReason} — ${emitterNode}'s exit gate holds them, so resume ${emitterNode} as below, never past it:`,
    ...emitterExitHalt.detailLines,
  ];
}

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
  } = runOptions;
  const runStartedAt = new Date();
  const specDirectoryName = resumeSpecDirectoryName ?? nextSpecDirectoryName(workingDirectory, requestedTaskDescription);
  const runStepTracker: RunStepTracker = { currentStep: "worktree" };
  // Threaded into every halt's printed resume command: flags that must survive
  // a halt/resume cycle or the resumed run silently loses the issue link or
  // reverts implement to the routed model. The escalation-approval halt uses
  // issueResumeFlags alone so its fresh --implement-model is the only one.
  const issueResumeFlags = issueResumeFlagsOf(issueReference);
  const persistentResumeFlags =
    issueResumeFlags +
    (implementModelOverride ? ` --implement-model ${implementModelOverride}` : "");
  const stageResults: StageRunResult[] = [];
  const escalationEvents: string[] = [];
  let runStart: RunStartContext | undefined;
  // complexityTier is the tier in force: the first rating's until the second applies.
  let complexityTier: ComplexityTier | undefined;
  let firstComplexityTier: ComplexityTier | undefined;
  let routingDecision: RoutingDecision | undefined;
  let requirementsRoutingDecision: RoutingDecision | undefined;
  let ticketContextLog: RunLogTicketContext | null = null;
  let pipelineOutcome = "error: unknown";
  // Where a usage-limit halt resumes: the node whose session hit the limit,
  // with the flags that reproduce its exact attempt (model, retry context).
  let usageLimitResumeNode: PipelineNodeName = startNode ?? "plan";
  let usageLimitResumeFlags = persistentResumeFlags;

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
          complexityTier,
          routingDecision,
          requirementsRoutingDecision,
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
    const stageLocation: StageLocation = { specDirectory, workingDirectory: executionDirectory, repositoryPath: workingDirectory };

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
      persistentResumeFlags + (resumeRetryContextFileName ? ` --retry-context ${resumeRetryContextFileName}` : ""),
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
    complexityTier = routingDecision.complexityTier;
    const recordedFirstTier = recordedFirstRatingTier(readSpecArtifact(specDirectory, complexityFileName));
    firstComplexityTier = isComplexityTier(recordedFirstTier) ? recordedFirstTier : complexityTier;

    // specs/0032: the second rating, once per run, before the first node after plan. Its tier
    // replaces complexityTier only when it moves at most one rung; a halt resumes at that node.
    const routeOnRequirements = async (
      resumeFlags: string,
      resumeTarget: string,
    ): Promise<RequirementsRoutingHalt | undefined> => {
      if (complexityTier === undefined) return undefined;
      const routingState = requirementsRoutingState(specDirectory, pinnedComplexityTier !== undefined);
      if (routingState === "hand-edited") {
        // complexityTier was read before plan ran, so an edit made during plan is applied here.
        complexityTier = parseComplexityTier(readSpecArtifact(specDirectory, complexityFileName));
        console.log(`route: ${complexityTier} binds — complexity.md was edited by hand, so no second rating is asked`);
      }
      if (routingState !== "due") return undefined;
      const firstTier = complexityTier;
      runStepTracker.currentStep = requirementsRoutingStepName;
      const requirementsRouting = await resolveRequirementsTier(
        specDirectory,
        executionDirectory,
        firstTier,
        stageResults,
        classifyRequirements,
      );
      if (requirementsRouting.routing === "failed") {
        return {
          haltReason: requirementsRouting.haltReason,
          detailLines: [
            "No fallback tier applies to the second rating. Resuming asks the router again; to keep the first " +
              `tier without asking, edit ${join(specDirectory, complexityFileName)} (any hand edit binds) and resume.`,
          ],
          extraResumeFlags: "",
        };
      }
      requirementsRoutingDecision = requirementsRouting.decision;
      const secondTier = requirementsRouting.decision.complexityTier;
      if (requirementsRouting.routing === "held") {
        return {
          haltReason: `route tier jump ${firstTier} → ${secondTier} needs approval`,
          detailLines: [
            `The second rating, on requirements.md, is two rungs from the first; the run moves one rung on its own, never two.`,
            `The resume command below approves ${secondTier}. To keep ${firstTier} instead:`,
            `  ${resumeCommand(specDirectory, `${resumeFlags} --route-tier ${firstTier}`, resumeTarget)}`,
            `Resuming without --route-tier keeps ${firstTier} too, and editing line 1 of complexity.md sets any tier; none of these re-rates.`,
          ],
          extraResumeFlags: ` --route-tier ${secondTier}`,
        };
      }
      complexityTier = secondTier;
      return undefined;
    };

    if (onlyStages) {
      pipelineOutcome = await runManualStageSequence(
        taskDescription,
        stageLocation,
        onlyStages,
        () => complexityTier!,
        routeOnRequirements,
        interactiveEnabled,
        stageResults,
        persistentResumeFlags,
        publishArchivePath,
        runStepTracker,
        collaborators.forge,
        maximumLoopBacksPerRun,
      );
      return stageResults;
    }

    // Loop-back counts live in edges.md (edgeRecord.ts), never here. What this invocation still
    // holds in memory is deliberately per invocation, not a loop-back counter: the escalation
    // state below, requirementsRoutingAsked, the stall check's previous failure, the banner note
    // of the traversal just taken, and a NEEDS-WEB round waiting for its emitter's fold-in
    // before it is recorded — lost with the invocation, so an unfinished round never counts.
    let currentNode: PipelineNodeName = startNode ?? "plan";
    let retryContextFileName: string | undefined = resumeRetryContextFileName;
    let requirementsRoutingAsked = false;
    let previousValidationFailure: { normalizedReport: string; worktreeState: string | undefined } | undefined;
    let pendingLoopBackNote: string | undefined;
    let pendingWebResearchTraversal: { edgeName: LoopBackEdgeName; triggerText: string } | undefined;
    // Re-derived once the second rating applies, before implement can have run or escalated.
    let startingImplementModelIdentifier =
      implementModelOverride ?? modelForStageAtTier("implement", complexityTier);
    let implementModelIdentifier = startingImplementModelIdentifier;
    if (implementModelOverride) console.log(`route: implement model override — ${implementModelOverride}`);
    // A halt that resumes implement after it failed a gate names the model that failed, like the
    // implement exit-gate halt: the persistent flags carry only a human's override, so after an
    // escalation they would resume on the routed model that already failed.
    const implementResumeFlagsInForce = (retryContextFile: string): string =>
      `${issueResumeFlags} --retry-context ${retryContextFile} --implement-model ${implementModelIdentifier}`;

    // Returns true when the run halted for escalation approval; the caller
    // must stop the transition loop. An "at-top" decision retries on the same
    // model — the retry caps still bound the number of attempts.
    let sameModelRetrySpent = false;
    const escalateImplementModel = (retryReason: string): boolean => {
      const escalationStep = resolveRetryStep(
        implementModelIdentifier,
        startingImplementModelIdentifier,
        sameModelRetrySpent,
      );
      if (escalationStep.decision === "retry-same-model") {
        sameModelRetrySpent = true;
        escalationEvents.push(`implement ${implementModelIdentifier} retried on the same model (${retryReason})`);
        return false;
      }
      if (escalationStep.decision === "approval-required") {
        const retryContextResumeFlag = retryContextFileName ? ` --retry-context ${retryContextFileName}` : "";
        pipelineOutcome = haltPipeline(
          `escalating implement to ${escalationStep.nextModelIdentifier} requires permission (${retryReason})`,
          [
            `Auto-escalation is capped at one rung above the starting model (${startingImplementModelIdentifier}) and never enters fable on its own; the one same-model retry of this run is spent.`,
            `The resume command below approves the escalation. To decline it: set --implement-model ${implementModelIdentifier} to retry the current model, drop the flag to fall back to the routed model, or fix the failure by hand in the worktree and resume --from validate.`,
          ],
          specDirectory,
          "implement",
          `${issueResumeFlags}${retryContextResumeFlag} --implement-model ${escalationStep.nextModelIdentifier}`,
        );
        return true;
      }
      if (escalationStep.decision === "escalate") {
        escalationEvents.push(
          `implement ${implementModelIdentifier} → ${escalationStep.nextModelIdentifier} (${retryReason})`,
        );
        implementModelIdentifier = escalationStep.nextModelIdentifier;
      }
      return false;
    };

    while (true) {
    if (currentNode !== "plan" && !requirementsRoutingAsked) {
      requirementsRoutingAsked = true;
      usageLimitResumeNode = currentNode;
      usageLimitResumeFlags = persistentResumeFlags;
      const requirementsHalt = await routeOnRequirements(persistentResumeFlags, `--from ${currentNode}`);
      if (requirementsHalt) {
        pipelineOutcome = haltPipeline(
          requirementsHalt.haltReason,
          requirementsHalt.detailLines,
          specDirectory,
          currentNode,
          `${persistentResumeFlags}${requirementsHalt.extraResumeFlags}`,
        );
        return stageResults;
      }
      if (!implementModelOverride) {
        startingImplementModelIdentifier = modelForStageAtTier("implement", complexityTier);
        implementModelIdentifier = startingImplementModelIdentifier;
      }
    }
    runStepTracker.currentStep = currentNode;
    if (stageSkippedAtTier(currentNode, complexityTier)) {
      announceTrivialTierSkip(currentNode, specDirectory);
      const nodeAfterSkippedNode = nodeAfter[currentNode];
      // Staying on the node would skip it again forever.
      if (nodeAfterSkippedNode === undefined) throw new Error(`${currentNode} is skipped at the ${complexityTier} tier but no node follows it`);
      currentNode = nodeAfterSkippedNode;
      continue;
    }

    const nodeEntryHalt = nodeEntryHaltDecision(currentNode, executionDirectory, specDirectory);
    if (nodeEntryHalt) {
      pipelineOutcome = haltPipeline(nodeEntryHalt.haltReason, nodeEntryHalt.detailLines, specDirectory, nodeEntryHalt.resumeNode, persistentResumeFlags);
      return stageResults;
    }

    if (currentNode === "validate") {
      console.log(
        formatStageBanner("validate", "code gate", "code", {
          currentIndex: pipelineNodeNames.indexOf("validate"),
          totalNodes: pipelineNodeNames.length,
        }),
      );
      const validationOutcome = runValidationNode(executionDirectory, recordedBaseCommitSha(specDirectory));
      if (validationOutcome.passed) {
        // A pass between two failures means implement moved: the next failure starts fresh.
        previousValidationFailure = undefined;
        currentNode = "review";
        continue;
      }
      // AC8: a retry that changed nothing in the failure halts before it spends a loop-back or
      // an escalation; the first failure of an invocation has nothing to compare against. Both
      // the report and the worktree must be unchanged: the report is only an output tail.
      const validationFailure = {
        normalizedReport: normalizedFailureReport(validationOutcome.failureReport),
        worktreeState: worktreeFingerprint(executionDirectory),
      };
      if (
        validationFailure.normalizedReport === previousValidationFailure?.normalizedReport &&
        validationFailure.worktreeState !== undefined &&
        validationFailure.worktreeState === previousValidationFailure.worktreeState
      ) {
        writeSpecFile(specDirectory, validationFileName, `# Validation failures (unchanged)\n\n${validationOutcome.failureReport}\n`);
        pipelineOutcome = haltPipeline(
          "validation failure unchanged since the previous attempt — the last implement retry changed nothing in the worktree or the failure",
          [validationOutcome.failureReport],
          specDirectory,
          "implement",
          implementResumeFlagsInForce(validationFileName),
        );
        return stageResults;
      }
      previousValidationFailure = validationFailure;
      const validateLoopBack = loopBackDecision(specDirectory, maximumLoopBacksPerRun, "validate→implement", {
        triggerText: validationOutcome.failingCheckNames.join(", "),
        implementModelIdentifier,
      });
      if (!validateLoopBack.taken) {
        if (validateLoopBack.halt === "unreadable-record") {
          pipelineOutcome = haltPipeline(validateLoopBack.haltReason, validateLoopBack.detailLines, specDirectory, "validate", persistentResumeFlags);
          return stageResults;
        }
        // Rewrite validation.md with the final attempt's report before halting:
        // the file otherwise still holds the previous report — the one the last
        // implement run already addressed — and a --retry-context resume would
        // feed the model stale failures.
        writeSpecFile(
          specDirectory,
          validationFileName,
          `# Validation failures (final attempt)\n\n${validationOutcome.failureReport}\n`,
        );
        pipelineOutcome = haltPipeline(
          `validation still failing — ${validateLoopBack.haltReason}`,
          [...validateLoopBack.detailLines, validationOutcome.failureReport],
          specDirectory,
          "implement",
          implementResumeFlagsInForce(validationFileName),
        );
        return stageResults;
      }
      writeSpecFile(
        specDirectory,
        validationFileName,
        `# Validation failures (attempt ${validateLoopBack.edgeCount})\n\n${validationOutcome.failureReport}\n`,
      );
      retryContextFileName = validationFileName;
      pendingLoopBackNote = validateLoopBack.bannerNote;
      if (escalateImplementModel(`validation retry ${validateLoopBack.edgeCount}`)) return stageResults;
      currentNode = "implement";
      continue;
    }

    const stageDefinition = stageDefinitionByName(currentNode);
    const runInteractively = retryContextFileName === undefined && stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stagePrompt = stageSessionPrompt(
      stageDefinition,
      specDirectory,
      taskDescription,
      executionDirectory,
      runInteractively,
      retryContextFileName,
    );
    usageLimitResumeNode = currentNode;
    usageLimitResumeFlags =
      currentNode === "implement"
        ? `${issueResumeFlags}${retryContextFileName ? ` --retry-context ${retryContextFileName}` : ""}` +
          ` --implement-model ${implementModelIdentifier}`
        : persistentResumeFlags;
    retryContextFileName = undefined;

    const nodeModelIdentifier =
      currentNode === "implement" ? implementModelIdentifier : modelForStageAtTier(currentNode, complexityTier);
    const loopBackNote = pendingLoopBackNote;
    pendingLoopBackNote = undefined;
    const stageOutputHalt = await runAgentNode(
      currentNode,
      nodeModelIdentifier,
      stagePrompt,
      stageLocation,
      stageResults,
      runInteractively,
      { currentIndex: pipelineNodeNames.indexOf(currentNode), totalNodes: pipelineNodeNames.length },
      loopBackNote,
    );
    if (stageOutputHalt) {
      pipelineOutcome = haltPipeline(stageOutputHalt, [], specDirectory, currentNode, usageLimitResumeFlags);
      return stageResults;
    }
    // The emitter just folded web-research's answers in: the round finished, so it counts now.
    if (pendingWebResearchTraversal) {
      const recordedRound = recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, pendingWebResearchTraversal.edgeName, {
        triggerText: pendingWebResearchTraversal.triggerText,
        implementModelIdentifier,
      });
      pendingWebResearchTraversal = undefined;
      if (!recordedRound.taken) {
        pipelineOutcome = haltPipeline(recordedRound.haltReason, recordedRound.detailLines, specDirectory, currentNode, persistentResumeFlags);
        return stageResults;
      }
    }

    const needsWebQuestions = unansweredWebQuestions(currentNode, specDirectory);
    const webResearchEdge = webResearchEdgeFrom(currentNode);
    if (needsWebQuestions.length > 0 && webResearchEdge) {
      const webResearchLoopBack = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, webResearchEdge.edgeName);
      if (!webResearchLoopBack.taken) {
        pipelineOutcome = haltPipeline(
          webResearchLoopBack.halt === "cap"
            ? `NEEDS-WEB lines remain in ${webQuestionDocuments[currentNode]} — ${webResearchLoopBack.haltReason}`
            : webResearchLoopBack.haltReason,
          [
            ...webResearchLoopBack.detailLines,
            ...needsWebQuestions,
            ...(webResearchLoopBack.halt === "cap" ? skipWebResearchRoundLines(currentNode, executionDirectory, specDirectory) : []),
          ],
          specDirectory,
          currentNode,
          persistentResumeFlags,
        );
        return stageResults;
      }
      runStepTracker.currentStep = "web-research";
      const webResearchStage = stageDefinitionByName("web-research");
      const webResearchOutputHalt = await runAgentNode(
        "web-research",
        modelForStageAtTier("web-research", complexityTier),
        webResearchStage.buildPrompt(specDirectory, needsWebQuestions.join("\n")),
        stageLocation,
        stageResults,
        false,
        undefined,
        webResearchLoopBack.bannerNote,
      );
      if (webResearchOutputHalt) {
        pipelineOutcome = haltPipeline(webResearchOutputHalt, [], specDirectory, currentNode, persistentResumeFlags);
        return stageResults;
      }
      pendingWebResearchTraversal = { edgeName: webResearchEdge.edgeName, triggerText: needsWebQuestions[0] };
      retryContextFileName = webResearchFileName;
      continue;
    }

    const nodeExitHalt = nodeExitHaltDecision(currentNode, executionDirectory, specDirectory);
    if (nodeExitHalt) {
      // usageLimitResumeFlags still holds this node's attempt flags: implement's model survives.
      pipelineOutcome = haltPipeline(
        nodeExitHalt.haltReason,
        nodeExitHalt.detailLines,
        specDirectory,
        nodeExitHalt.resumeNode,
        nodeExitHalt.resumeNode === "implement" ? usageLimitResumeFlags : persistentResumeFlags,
      );
      return stageResults;
    }

    const nextNode = nodeAfter[currentNode];
    if (nextNode !== undefined) {
      currentNode = nextNode;
    } else if (currentNode === "review") {
      const reviewGate = reviewGateBeforeVerdictEdge(
        specDirectory,
        persistentResumeFlags,
        implementResumeFlagsAfterPreemptedReviewEdge(
          issueReference,
          implementModelIdentifier,
          startingImplementModelIdentifier,
          sameModelRetrySpent,
        ),
      );
      if (reviewGate.haltOutcome !== undefined) {
        pipelineOutcome = reviewGate.haltOutcome;
        return stageResults;
      }
      if (reviewGate.verdict === "APPROVE") {
        currentNode = "merge-request";
      } else {
        const reviewText = readSpecArtifact(specDirectory, reviewFileName);
        const verdictLines = extractMarkerLines(reviewText, "VERDICT:");
        const reviewLoopBack = loopBackDecision(specDirectory, maximumLoopBacksPerRun, "review→implement", {
          triggerText: (verdictLines.find((verdictLine) => verdictLine.includes("REQUEST_CHANGES")) ?? verdictLines[0] ?? "").trim(),
          implementModelIdentifier,
        });
        if (!reviewLoopBack.taken) {
          pipelineOutcome =
            reviewLoopBack.halt === "unreadable-record"
              ? haltPipeline(reviewLoopBack.haltReason, reviewLoopBack.detailLines, specDirectory, "review", persistentResumeFlags)
              : haltPipeline(
                  `review still requesting changes — ${reviewLoopBack.haltReason}`,
                  [...reviewLoopBack.detailLines, ...verdictLines],
                  specDirectory,
                  "implement",
                  implementResumeFlagsInForce(reviewFileName),
                );
          return stageResults;
        }
        retryContextFileName = reviewFileName;
        pendingLoopBackNote = reviewLoopBack.bannerNote;
        if (escalateImplementModel(`review iteration ${reviewLoopBack.edgeCount}`)) return stageResults;
        currentNode = "implement";
      }
    } else if (currentNode === "merge-request") {
      publishAfterMergeRequest(specDirectory, executionDirectory, publishArchivePath, collaborators.forge);
      if (issueReference) {
        publishOrDeferTicketNote(
          issueReference,
          publishTicketOverride,
          executionDirectory,
          specDirectory,
          specDirectoryName,
          collaborators,
        );
      }
      pipelineOutcome = "completed";
      return stageResults;
    }
    }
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
        ? haltManualStagesOnUsageLimit(pipelineError, onlyStages, specDirectory, persistentResumeFlags)
        : haltPipeline(
            pipelineError.message,
            [usageLimitHaltDetail],
            specDirectory,
            usageLimitResumeNode,
            usageLimitResumeFlags,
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
