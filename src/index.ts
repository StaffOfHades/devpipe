import { pipelineNodeNames, runPipeline, type PipelineNodeName } from "./pipeline.js";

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
  const stagesFlagValue = takeFlagValue(commandLineArguments, "--stages");
  const specFlagValue = takeFlagValue(commandLineArguments, "--spec");
  const fromFlagValue = takeFlagValue(commandLineArguments, "--from");
  const noInteractiveFlag = takeBooleanFlag(commandLineArguments, "--no-interactive");
  const noWorktreeFlag = takeBooleanFlag(commandLineArguments, "--no-worktree");

  const onlyStages = stagesFlagValue?.split(",");
  if (fromFlagValue && !pipelineNodeNames.includes(fromFlagValue as PipelineNodeName)) {
    console.error(`--from must be one of: ${pipelineNodeNames.join(", ")}`);
    process.exit(1);
  }
  if (fromFlagValue && !specFlagValue) {
    console.error("--from requires --spec to identify the run being resumed");
    process.exit(1);
  }

  const taskDescription = commandLineArguments.join(" ").trim();
  if (!taskDescription) {
    console.error(
      'usage: devpipe "<task description>" [--stages plan,research,...] [--spec NNNN-slug] ' +
        "[--from <node>] [--no-interactive] [--no-worktree]",
    );
    process.exit(1);
  }

  const stageResults = await runPipeline(
    taskDescription,
    process.cwd(),
    onlyStages,
    specFlagValue,
    fromFlagValue as PipelineNodeName | undefined,
    !noInteractiveFlag,
    !noWorktreeFlag,
  );
  const totalCostUsd = stageResults.reduce((sum, result) => sum + result.costUsd, 0);
  console.log(`\nRun finished (${stageResults.length} agent stages). Total cost: $${totalCostUsd.toFixed(4)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
