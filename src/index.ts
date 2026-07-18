import { runEvalHarness } from "./evals.js";
import { fetchForgeIssue, forgeIssueMarkdown } from "./forge.js";
import { pipelineNodeNames, runPipeline, type PipelineNodeName } from "./pipeline.js";
import { postStandaloneReview, runStandaloneReview } from "./review.js";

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

  const stagesFlagValue = takeFlagValue(commandLineArguments, "--stages");
  const specFlagValue = takeFlagValue(commandLineArguments, "--spec");
  const fromFlagValue = takeFlagValue(commandLineArguments, "--from");
  const noInteractiveFlag = takeBooleanFlag(commandLineArguments, "--no-interactive");
  const noWorktreeFlag = takeBooleanFlag(commandLineArguments, "--no-worktree");
  const issueFlagValue = takeFlagValue(commandLineArguments, "--issue");

  const onlyStages = stagesFlagValue?.split(",");
  if (fromFlagValue && !pipelineNodeNames.includes(fromFlagValue as PipelineNodeName)) {
    console.error(`--from must be one of: ${pipelineNodeNames.join(", ")}`);
    process.exit(1);
  }
  if (fromFlagValue && !specFlagValue) {
    console.error("--from requires --spec to identify the run being resumed");
    process.exit(1);
  }

  let taskDescription = commandLineArguments.join(" ").trim();
  let issueMarkdown: string | undefined;
  if (issueFlagValue && !specFlagValue) {
    const forgeIssue = fetchForgeIssue(process.cwd(), issueFlagValue);
    issueMarkdown = forgeIssueMarkdown(forgeIssue);
    console.log(`issue: ${forgeIssue.forgeName} ${forgeIssue.issueReference} — ${forgeIssue.title}`);
    taskDescription =
      `Implement ${forgeIssue.forgeName} issue ${forgeIssue.issueReference}: ${forgeIssue.title}. ` +
      `The full issue text is in the spec directory's issue.md.` +
      (taskDescription ? ` Additional instructions: ${taskDescription}` : "");
  }
  if (!taskDescription) {
    console.error(
      'usage: devpipe "<task description>" [--issue <ref>] [--stages plan,research,...] ' +
        "[--spec NNNN-slug] [--from <node>] [--no-interactive] [--no-worktree]",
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
  });
  const totalCostUsd = stageResults.reduce((sum, result) => sum + result.costUsd, 0);
  console.log(`\nRun finished (${stageResults.length} agent stages). Total cost: $${totalCostUsd.toFixed(4)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
