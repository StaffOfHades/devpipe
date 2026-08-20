import { existsSync } from "node:fs";
import { join } from "node:path";
import { runEvalHarness } from "./evals.js";
import { pipelineNodeNames, runPipeline, type PipelineNodeName } from "./pipeline.js";
import { postStandaloneReview, runStandaloneReview } from "./review.js";
import { publishTicketBreakdown, runTicketBreakdown } from "./tickets.js";
import { fetchTrackerTicket, publishMergeRequestTicketNote, trackerTicketMarkdown } from "./tracker.js";
import { runBranchName, worktreesRootForRepository } from "./worktree.js";

function takeFlagValue(commandLineArguments: string[], flagName: string): string | undefined {
  const flagIndex = commandLineArguments.indexOf(flagName);
  if (flagIndex === -1) return undefined;
  const flagValue = commandLineArguments[flagIndex + 1];
  commandLineArguments.splice(flagIndex, 2);
  return flagValue;
}

function takeBooleanFlag(commandLineArguments: string[], flagName: string): boolean {
  const flagIndex = commandLineArguments.indexOf(flagName);
  if (flagIndex === -1) return false;
  commandLineArguments.splice(flagIndex, 1);
  return true;
}

async function main(): Promise<void> {
  const commandLineArguments = process.argv.slice(2);

  if (commandLineArguments[0] === "eval") {
    const evalArguments = commandLineArguments.slice(1);
    const onlyEvalName = takeFlagValue(evalArguments, "--only");
    const allEvalsPassed = await runEvalHarness(onlyEvalName);
    process.exit(allEvalsPassed ? 0 : 1);
  }

  if (commandLineArguments[0] === "review") {
    const reviewArguments = commandLineArguments.slice(1);
    const postFlag = takeBooleanFlag(reviewArguments, "--post");
    const formalFlag = takeBooleanFlag(reviewArguments, "--formal");
    const mergeRequestReference = reviewArguments.join(" ").trim();
    if (!mergeRequestReference) {
      console.error("usage: devpipe review <MR number or URL> [--post [--formal]]");
      process.exit(1);
    }
    if (formalFlag && !postFlag) {
      console.error("--formal requires --post");
      process.exit(1);
    }
    if (postFlag) postStandaloneReview(process.cwd(), mergeRequestReference, formalFlag);
    else await runStandaloneReview(process.cwd(), mergeRequestReference);
    return;
  }

  if (commandLineArguments[0] === "tickets") {
    const ticketsArguments = commandLineArguments.slice(1);
    const postFlag = takeBooleanFlag(ticketsArguments, "--post");
    const documentPath = ticketsArguments.join(" ").trim();
    if (!documentPath) {
      console.error("usage: devpipe tickets <doc-path> [--post]");
      process.exit(1);
    }
    if (postFlag) publishTicketBreakdown(process.cwd(), documentPath);
    else await runTicketBreakdown(process.cwd(), documentPath);
    return;
  }

  if (commandLineArguments[0] === "ticket-note") {
    const ticketNoteArguments = commandLineArguments.slice(1);
    const specDirectoryName = takeFlagValue(ticketNoteArguments, "--spec");
    const ticketReference = ticketNoteArguments.join(" ").trim();
    if (!ticketReference || !specDirectoryName) {
      console.error("usage: devpipe ticket-note <ticket-ref> --spec <NNNN-slug>");
      process.exit(1);
    }
    const worktreeSpecDirectory = join(
      worktreesRootForRepository(process.cwd()),
      specDirectoryName,
      "specs",
      specDirectoryName,
    );
    const checkoutSpecDirectory = join(process.cwd(), "specs", specDirectoryName);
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

  const onlyStages = stagesFlagValue?.split(",");
  if (fromFlagValue && !pipelineNodeNames.includes(fromFlagValue as PipelineNodeName)) {
    console.error(`--from must be one of: ${pipelineNodeNames.join(", ")}`);
    process.exit(1);
  }
  if (fromFlagValue && !specFlagValue) {
    console.error("--from requires --spec to identify the run being resumed");
    process.exit(1);
  }
  if (retryContextFlagValue && fromFlagValue !== "implement") {
    console.error("--retry-context only applies when resuming with --from implement");
    process.exit(1);
  }

  let taskDescription = commandLineArguments.join(" ").trim();
  let issueMarkdown: string | undefined;
  let issueReference: string | undefined;
  if (issueFlagValue && !specFlagValue) {
    const trackerTicket = fetchTrackerTicket(process.cwd(), issueFlagValue);
    issueMarkdown = trackerTicketMarkdown(trackerTicket);
    issueReference = trackerTicket.ticketReference;
    console.log(`issue: ${trackerTicket.trackerType} ${trackerTicket.ticketReference} — ${trackerTicket.title}`);
    taskDescription =
      `Implement ${trackerTicket.trackerType} ticket ${trackerTicket.ticketReference}: ${trackerTicket.title}. ` +
      `The full ticket text is in the spec directory's issue.md.` +
      (taskDescription ? ` Additional instructions: ${taskDescription}` : "");
  } else if (issueFlagValue) {
    issueReference = issueFlagValue;
  }
  if (!taskDescription) {
    console.error(
      'usage: devpipe "<task description>" [--issue <ref>] [--stages plan,research,...] ' +
        "[--spec NNNN-slug] [--from <node>] [--no-interactive] [--no-worktree] " +
        "[--publish-ticket | --no-publish-ticket] [--implement-model <model>] " +
        "[--retry-context <spec-file>]\n" +
        "       devpipe review <MR-ref> [--post [--formal]]\n" +
        "       devpipe tickets <doc-path> [--post]\n" +
        "       devpipe ticket-note <ticket-ref> --spec <NNNN-slug>\n" +
        "       devpipe eval [--only <name>]",
    );
    process.exit(1);
  }

  const stageResults = await runPipeline(taskDescription, process.cwd(), {
    onlyStages,
    resumeSpecDirectoryName: specFlagValue,
    startNode: fromFlagValue as PipelineNodeName | undefined,
    interactiveEnabled: !noInteractiveFlag,
    worktreeEnabled: !noWorktreeFlag,
    issueMarkdown,
    issueReference,
    publishTicketOverride: publishTicketFlag ? true : noPublishTicketFlag ? false : undefined,
    implementModelOverride: implementModelFlagValue,
    retryContextFileName: retryContextFlagValue,
  });
  const totalCostUsd = stageResults.reduce((sum, result) => sum + result.costUsd, 0);
  console.log(`\nRun finished (${stageResults.length} agent stages). Total cost: $${totalCostUsd.toFixed(4)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
