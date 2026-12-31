#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { recordProjectForge } from "./forge/forge.js";
import {
  CommandLineUsageError,
  devpipeUsageText,
  isHelpRequested,
  rejectUnrecognizedFlags,
  takeBooleanFlag,
  takeChoiceFlag,
  takeFlagValue,
  takeFlagValuePair,
} from "./commandLine.js";
import { cleanupExitCode, cleanupRuns, formatCleanupDecision } from "./commands/cleanup.js";
import { evalKinds, runEvalHarness } from "./commands/evals.js";
import {
  formatObservationListLine,
  markObservationFiled,
  ObserveError,
  recordHumanObservation,
  resolveObserveSpecTarget,
  unfiledObservationsNewestFirst,
} from "./run/observations.js";
import { isPipelineNodeName } from "./pipeline/nodes.js";
import { runPipeline } from "./pipeline/runPipeline.js";
import { listedStagesRefusal, retryContextRefusal, startNodeRefusal } from "./pipeline/transitionTable.js";
import { complexityTiers } from "./routing/router.js";
import { postStandaloneReview, runStandaloneReview } from "./commands/review.js";
import { interruptExitCode, RunInterruptedError } from "./platform/runInterruption.js";
import { specDirectoryPath } from "./specification/specRepository.js";
import { publishTicketBreakdown, runTicketBreakdown } from "./commands/tickets.js";
import {
  issueExtrasMarkdown,
  issueTaskDescription,
  projectTracker,
  publishMergeRequestTicketNote,
  ticketContextRecord,
  trackerTicketMarkdown,
  type TicketContextRecord,
} from "./tracker/tracker.js";
import { runBranchName, worktreesRootForRepository } from "./platform/worktree.js";

// Every command that speaks to the forge starts here — the pipeline and the subcommands alike —
// so none of them acts on a record the repository's remote has since contradicted.
function recordProjectForgeAtCommandStart(): void {
  const forgeRecord = recordProjectForge(process.cwd());
  if (forgeRecord.previousForgeName !== undefined && forgeRecord.forgeName !== forgeRecord.previousForgeName) {
    console.log(`forge: ${forgeRecord.forgeName} recorded (was ${forgeRecord.previousForgeName})`);
  }
  if (forgeRecord.recordKeptForUnrecognizedOrigin) {
    console.log(
      `forge: origin host matches no known forge; using the recorded ${forgeRecord.forgeName} — set "forge" in .devpipe.json to confirm or correct it`,
    );
  }
}

async function main(): Promise<void> {
  const commandLineArguments = process.argv.slice(2);
  if (isHelpRequested(commandLineArguments)) {
    console.log(devpipeUsageText);
    return;
  }

  if (commandLineArguments[0] === "eval") {
    const evalArguments = commandLineArguments.slice(1);
    const onlyEvalName = takeFlagValue(evalArguments, "--only");
    const evalKind = takeChoiceFlag(evalArguments, "--kind", evalKinds);
    rejectUnrecognizedFlags(evalArguments);
    const allEvalsPassed = await runEvalHarness({ onlyEvalName, kind: evalKind });
    process.exit(allEvalsPassed ? 0 : 1);
  }

  if (commandLineArguments[0] === "cleanup") {
    const cleanupArguments = commandLineArguments.slice(1);
    const dryRunFlag = takeBooleanFlag(cleanupArguments, "--dry-run");
    const forceFlag = takeBooleanFlag(cleanupArguments, "--force");
    rejectUnrecognizedFlags(cleanupArguments);
    recordProjectForgeAtCommandStart();
    const decisions = cleanupRuns(process.cwd(), { runNames: cleanupArguments, dryRun: dryRunFlag, force: forceFlag });
    if (decisions.length === 0) console.log("cleanup: no run worktrees for this repository");
    for (const decision of decisions) console.log(formatCleanupDecision(decision));
    process.exitCode = cleanupExitCode(decisions);
    return;
  }

  if (commandLineArguments[0] === "review") {
    const reviewArguments = commandLineArguments.slice(1);
    const postFlag = takeBooleanFlag(reviewArguments, "--post");
    const formalFlag = takeBooleanFlag(reviewArguments, "--formal");
    rejectUnrecognizedFlags(reviewArguments);
    const mergeRequestReference = reviewArguments.join(" ").trim();
    if (!mergeRequestReference) {
      console.error("usage: devpipe review <MR number or URL> [--post [--formal]]");
      process.exit(1);
    }
    if (formalFlag && !postFlag) {
      console.error("--formal requires --post");
      process.exit(1);
    }
    recordProjectForgeAtCommandStart();
    if (postFlag) postStandaloneReview(process.cwd(), mergeRequestReference, formalFlag);
    else await runStandaloneReview(process.cwd(), mergeRequestReference);
    return;
  }

  if (commandLineArguments[0] === "tickets") {
    const ticketsArguments = commandLineArguments.slice(1);
    const postFlag = takeBooleanFlag(ticketsArguments, "--post");
    rejectUnrecognizedFlags(ticketsArguments);
    const documentPath = ticketsArguments.join(" ").trim();
    if (!documentPath) {
      console.error("usage: devpipe tickets <doc-path> [--post]");
      process.exit(1);
    }
    recordProjectForgeAtCommandStart();
    if (postFlag) publishTicketBreakdown(process.cwd(), documentPath);
    else await runTicketBreakdown(process.cwd(), documentPath);
    return;
  }

  if (commandLineArguments[0] === "observe") {
    runObserveCommand(commandLineArguments.slice(1));
    return;
  }

  if (commandLineArguments[0] === "ticket-note") {
    const ticketNoteArguments = commandLineArguments.slice(1);
    const specDirectoryName = takeFlagValue(ticketNoteArguments, "--spec");
    rejectUnrecognizedFlags(ticketNoteArguments);
    const ticketReference = ticketNoteArguments.join(" ").trim();
    if (!ticketReference || !specDirectoryName) {
      console.error("usage: devpipe ticket-note <ticket-ref> --spec <NNNN-slug>");
      process.exit(1);
    }
    recordProjectForgeAtCommandStart();
    const worktreeSpecDirectory = specDirectoryPath(
      join(worktreesRootForRepository(process.cwd()), specDirectoryName),
      specDirectoryName,
    );
    const checkoutSpecDirectory = specDirectoryPath(process.cwd(), specDirectoryName);
    const specDirectory = existsSync(worktreeSpecDirectory) ? worktreeSpecDirectory : checkoutSpecDirectory;
    publishMergeRequestTicketNote(process.cwd(), ticketReference, specDirectory, runBranchName(specDirectoryName));
    return;
  }

  const stagesFlagValue = takeFlagValue(commandLineArguments, "--stages");
  const specFlagValue = takeFlagValue(commandLineArguments, "--spec");
  const fromFlagValue = takeFlagValue(commandLineArguments, "--from");
  const noInteractiveFlag = takeBooleanFlag(commandLineArguments, "--no-interactive");
  const noWorktreeFlag = takeBooleanFlag(commandLineArguments, "--no-worktree");
  const issueFlagValue = takeFlagValue(commandLineArguments, "--issue");
  const publishTicketFlag = takeBooleanFlag(commandLineArguments, "--publish-ticket");
  const noPublishTicketFlag = takeBooleanFlag(commandLineArguments, "--no-publish-ticket");
  const implementModelFlagValue = takeFlagValue(commandLineArguments, "--implement-model");
  const retryContextFlagValue = takeFlagValue(commandLineArguments, "--retry-context");
  const routeTierFlagValue = takeChoiceFlag(commandLineArguments, "--route-tier", complexityTiers);
  rejectUnrecognizedFlags(commandLineArguments);

  const onlyStages = stagesFlagValue?.split(",");
  const runShapeRefusal = (onlyStages && listedStagesRefusal(onlyStages)) || (fromFlagValue && startNodeRefusal(fromFlagValue));
  if (runShapeRefusal) {
    console.error(runShapeRefusal);
    process.exit(1);
  }
  if (fromFlagValue && !specFlagValue) {
    console.error("--from requires --spec to identify the run being resumed");
    process.exit(1);
  }
  if (routeTierFlagValue && !specFlagValue) {
    console.error("--route-tier answers a held second rating, so it requires --spec to identify the halted run");
    process.exit(1);
  }
  const retryContextProblem = retryContextFlagValue && retryContextRefusal(onlyStages, fromFlagValue, specFlagValue !== undefined);
  if (retryContextProblem) {
    console.error(retryContextProblem);
    process.exit(1);
  }

  recordProjectForgeAtCommandStart();

  let taskDescription = commandLineArguments.join(" ").trim();
  let issueMarkdown: string | undefined;
  let ticketExtrasMarkdown: string | undefined;
  let fetchedTicketContextRecord: TicketContextRecord | undefined;
  let issueReference: string | undefined;
  if (issueFlagValue && !specFlagValue) {
    const trackerTicket = projectTracker(process.cwd()).fetchTicket(issueFlagValue);
    issueMarkdown = trackerTicketMarkdown(trackerTicket);
    ticketExtrasMarkdown = issueExtrasMarkdown(trackerTicket);
    fetchedTicketContextRecord = ticketContextRecord(trackerTicket);
    issueReference = trackerTicket.ticketReference;
    console.log(`issue: ${trackerTicket.trackerType} ${trackerTicket.ticketReference} — ${trackerTicket.title}`);
    taskDescription = issueTaskDescription(trackerTicket, taskDescription);
  } else if (issueFlagValue) {
    issueReference = issueFlagValue;
  }
  // A resumed run reads its task from the spec folder's task.md.
  if (!taskDescription && !specFlagValue) {
    console.error(devpipeUsageText);
    process.exit(1);
  }

  const stageResults = await runPipeline(taskDescription, process.cwd(), {
    onlyStages,
    resumeSpecDirectoryName: specFlagValue,
    startNode: isPipelineNodeName(fromFlagValue) ? fromFlagValue : undefined,
    interactiveEnabled: !noInteractiveFlag,
    worktreeEnabled: !noWorktreeFlag,
    issueMarkdown,
    issueExtrasMarkdown: ticketExtrasMarkdown,
    ticketContextRecord: fetchedTicketContextRecord,
    issueReference,
    publishTicketOverride: publishTicketFlag ? true : noPublishTicketFlag ? false : undefined,
    implementModelOverride: implementModelFlagValue,
    retryContextFileName: retryContextFlagValue,
    approvedRouteTier: routeTierFlagValue,
  });
  const totalCostUsd = stageResults.reduce((sum, result) => sum + result.costUsd, 0);
  console.log(`\nRun finished (${stageResults.length} agent stages). Total cost: $${totalCostUsd.toFixed(4)}`);
}

const observeUsageText = 'usage: devpipe observe "<text>" [--spec NNNN-slug] | --list | --filed <id> <issue-ref>';

// Three exclusive modes. Everything after a `--` is text, so a note may start with a dash
// without being refused as an unrecognized flag.
function runObserveCommand(observeArguments: string[]): void {
  const separatorIndex = observeArguments.indexOf("--");
  const flagArguments = separatorIndex === -1 ? [...observeArguments] : observeArguments.slice(0, separatorIndex);
  const textAfterSeparator = separatorIndex === -1 ? [] : observeArguments.slice(separatorIndex + 1);
  const specDirectoryName = takeFlagValue(flagArguments, "--spec");
  const listFlag = takeBooleanFlag(flagArguments, "--list");
  const filedFlagValues = takeFlagValuePair(flagArguments, "--filed");
  rejectUnrecognizedFlags(flagArguments);
  const observationText = [...flagArguments, ...textAfterSeparator].join(" ").trim();
  const selectedModeCount = [observationText !== "", listFlag, filedFlagValues !== undefined].filter(Boolean).length;
  if (selectedModeCount !== 1 || (specDirectoryName !== undefined && observationText === "")) {
    console.error(observeUsageText);
    process.exit(1);
  }
  try {
    if (listFlag) {
      const unfiledObservations = unfiledObservationsNewestFirst();
      if (unfiledObservations.length === 0) console.log("observe: no unfiled observations");
      for (const observation of unfiledObservations) console.log(formatObservationListLine(observation));
    } else if (filedFlagValues) {
      const [observationId, issueRef] = filedFlagValues;
      const replacedIssueRef = markObservationFiled(observationId, issueRef);
      console.log(
        replacedIssueRef === null
          ? `observe: ${observationId} filed as ${issueRef}`
          : `observe: ${observationId} filed as ${issueRef}, replacing ${replacedIssueRef}`,
      );
    } else {
      const observationLogEntry = recordHumanObservation(
        observationText,
        process.cwd(),
        resolveObserveSpecTarget(process.cwd(), specDirectoryName),
      );
      console.log(`observe: logged ${observationLogEntry.id}${observationLogEntry.spec ? ` (${observationLogEntry.spec})` : ""}`);
    }
  } catch (observeError) {
    if (!(observeError instanceof ObserveError)) throw observeError;
    console.error(`observe: ${observeError.message}`);
    process.exit(1);
  }
}

main().catch((error) => {
  if (error instanceof CommandLineUsageError) {
    console.error(`devpipe: ${error.message}\n${devpipeUsageText}`);
  } else if (error instanceof RunInterruptedError) {
    console.error(`devpipe: ${error.message}`);
    process.exit(interruptExitCode(error.signal));
  } else {
    console.error(error);
  }
  process.exit(1);
});
