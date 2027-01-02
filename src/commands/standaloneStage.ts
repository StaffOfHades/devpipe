import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { formatStageBanner, formatStageDone } from "../platform/terminal.js";
import { type ComplexityTier, modelForStageAtTier } from "../routing/router.js";
import { levelOneRouterInput, type RoutingDecision } from "../routing/routerInput.js";
import { resolveComplexityTier } from "../routing/tierResolution.js";
import { harvestObservations } from "../run/observations.js";
import { appendRunLogEntry, runLogRouting, runLogStageEntries } from "../run/runLog.js";
import { runInteractiveStage } from "../stage/interactive.js";
import { runStage, type StageRunResult } from "../stage/stageSession.js";
import { type PipelineStageDefinition, type StageName, stageDefinitionByName } from "../stage/stages.js";

export interface StandaloneStageRun {
  stageName: StageName;
  repositoryDirectory: string;
  // The stage writes its documents in the working folder and runs its session in the
  // execution directory; neither is a run worktree with a spec repository.
  workingFolder: string;
  executionDirectory: string;
  routerTaskText: string;
  runLogTaskDescription: string;
  bannerModelNote?: string;
  conversationalOnTerminal: boolean;
  // Set only by the eval harness, like a pipeline run's pin (specs/0021): no router call.
  pinnedComplexityTier?: ComplexityTier;
  buildPrompt: (stageDefinition: PipelineStageDefinition, runInteractively: boolean) => string;
  // Reads what the stage wrote, prints the human's next step, and returns the run log outcome.
  reportOutcome: () => string;
}

// One stage outside the pipeline: routed, run, harvested and logged as a run of its own. The
// run log line is written whether the stage finished, failed or never started.
export async function runStandaloneStage(standaloneStageRun: StandaloneStageRun): Promise<void> {
  const { stageName, repositoryDirectory, workingFolder, executionDirectory } = standaloneStageRun;
  const stageDefinition = stageDefinitionByName(stageName);
  const runStartedAt = new Date();
  const stageResults: StageRunResult[] = [];
  let runOutcome = "error: unknown";
  let complexityTier: ComplexityTier | undefined;
  let routingDecision: RoutingDecision | undefined;
  let stageModelIdentifier: string | undefined;
  try {
    routingDecision = await resolveComplexityTier(
      levelOneRouterInput(standaloneStageRun.routerTaskText),
      executionDirectory,
      workingFolder,
      stageResults,
      standaloneStageRun.pinnedComplexityTier,
    );
    complexityTier = routingDecision.complexityTier;
    const modelIdentifier = modelForStageAtTier(stageName, complexityTier);
    stageModelIdentifier = modelIdentifier;
    const runInteractively = standaloneStageRun.conversationalOnTerminal && process.stdin.isTTY === true;
    const stagePrompt = standaloneStageRun.buildPrompt(stageDefinition, runInteractively);
    const bannerModelText = standaloneStageRun.bannerModelNote
      ? `${modelIdentifier}, ${standaloneStageRun.bannerModelNote}`
      : modelIdentifier;
    console.log(formatStageBanner(stageName, bannerModelText, runInteractively ? "ai+human" : "ai"));
    const stageResult = await (runInteractively ? runInteractiveStage : runStage)(
      stageDefinition,
      modelIdentifier,
      stagePrompt,
      workingFolder,
      executionDirectory,
      false,
    );
    stageResults.push(stageResult);
    console.log(formatStageDone(stageName, stageResult.costUsd, stageResult.numTurns, stageResult.durationMs));
    runOutcome = standaloneStageRun.reportOutcome();
  } catch (stageError) {
    runOutcome = `error: ${stageError instanceof Error ? stageError.message : String(stageError)}`;
    throw stageError;
  } finally {
    // The working folder has no history and one stage writes it, so every new line is the
    // stage's; a stage that never started leaves nothing of its own to harvest.
    if (stageModelIdentifier !== undefined) {
      harvestObservations({
        workingFolder,
        specName: basename(workingFolder),
        stageName,
        modelIdentifier: stageModelIdentifier,
        repositoryPath: repositoryDirectory,
        attributeWritersByCheckpointCommits: false,
      });
    }
    appendRunLogEntry({
      schemaVersion: 1,
      runId: randomUUID(),
      startedAt: runStartedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      repositoryPath: repositoryDirectory,
      specDirectoryName: basename(workingFolder),
      taskDescription: standaloneStageRun.runLogTaskDescription,
      complexityTier: complexityTier ?? null,
      routing: runLogRouting(routingDecision),
      resumedFromNode: null,
      manualStages: [stageName],
      outcome: runOutcome,
      escalations: [],
      totalCostUsd: stageResults.reduce((runningTotal, stageResult) => runningTotal + stageResult.costUsd, 0),
      stages: runLogStageEntries(stageResults),
    });
  }
}
