import { existsSync } from "node:fs";
import { join } from "node:path";
import { pipelineStages, type PipelineStageDefinition, type TddPromptContext } from "../stages.js";
import {
  existingTestFilesChangedByTdd,
  detectTestFrameworks,
  readTddRecord,
  tddFilesChangedSinceUnmark,
} from "../tdd.js";
import { tddPlanFileName } from "../specFormat.js";
import { readBaseCommitSha, tddBaseCommitSha } from "./baseCommit.js";

// Only a run whose spec folder holds plan.md hands implement and review anything about tdd,
// so an older or trivial run's prompts stay as they were (AC5).
function tddPromptContextFor(stageName: string, specDirectory: string, executionDirectory: string): TddPromptContext | undefined {
  if (stageName === "tdd") return { detectedTestFrameworks: detectTestFrameworks(executionDirectory) };
  if ((stageName !== "implement" && stageName !== "review") || !existsSync(join(specDirectory, tddPlanFileName))) return undefined;
  const baseCommitSha = tddBaseCommitSha(specDirectory, executionDirectory);
  return stageName === "implement"
    ? { tddFilePaths: readTddRecord(executionDirectory, baseCommitSha)?.filePaths ?? [] }
    : {
        tddFilesChangedSinceUnmark: tddFilesChangedSinceUnmark(executionDirectory, baseCommitSha),
        existingTestFilesChangedByTdd: existingTestFilesChangedByTdd(executionDirectory, baseCommitSha),
      };
}

function defaultStagePrompt(
  stageDefinition: PipelineStageDefinition,
  specDirectory: string,
  taskDescription: string,
  executionDirectory: string,
): string {
  const baseCommitSha =
    stageDefinition.stageName === "review" ? readBaseCommitSha(specDirectory, executionDirectory) : undefined;
  return stageDefinition.buildPrompt(
    specDirectory,
    taskDescription,
    baseCommitSha,
    tddPromptContextFor(stageDefinition.stageName, specDirectory, executionDirectory),
  );
}

export function stageSessionPrompt(
  stageDefinition: PipelineStageDefinition,
  specDirectory: string,
  taskDescription: string,
  executionDirectory: string,
  runInteractively: boolean,
  retryContextFileName?: string,
): string {
  const tddPromptContext = tddPromptContextFor(stageDefinition.stageName, specDirectory, executionDirectory);
  if (retryContextFileName && stageDefinition.buildRetryPrompt) {
    return stageDefinition.buildRetryPrompt(specDirectory, retryContextFileName, tddPromptContext);
  }
  if (runInteractively && stageDefinition.buildInteractivePrompt) {
    return stageDefinition.buildInteractivePrompt(specDirectory, taskDescription, tddPromptContext);
  }
  return defaultStagePrompt(stageDefinition, specDirectory, taskDescription, executionDirectory);
}

export function stageDefinitionByName(stageName: string): PipelineStageDefinition {
  const stageDefinition = pipelineStages.find((candidate) => candidate.stageName === stageName);
  if (!stageDefinition) throw new Error(`unknown stage: ${stageName}`);
  return stageDefinition;
}
