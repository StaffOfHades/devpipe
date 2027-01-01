import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { installStageSkillsAnnounced } from "../stage/stageSkills.js";
import type { ComplexityTier, requirementsRoutingStepName } from "../routing/router.js";
import type { ticketSummaryStepName } from "../routing/ticketSummary.js";
import type { StageRunResult } from "../stage/stageSession.js";
import {
  ensureSpecRepository,
  migrateLegacySpecLayout,
  readSpecArtifact,
  specDirectoryPath,
  specsDirectoryName,
  writeSpecFile,
} from "../specification/specRepository.js";
import { runLogRatedRouting, runLogStageEntries, type RunLogEntry, type RunLogTicketContext } from "../run/runLog.js";
import type { RoutingDecision } from "../routing/routerInput.js";
import { issueExtrasFileName, issueFileName, taskFileName } from "../specification/specFileNames.js";
import {
  ensureRunWorktree,
  archiveRootForRepository,
  archivedRunNumbers,
  existingRunBranchNumbers,
  runBranchName,
  runWorktreeSetupCommands,
} from "../platform/worktree.js";
import type { PipelineNodeName } from "./nodes.js";
import { recordBaseCommit } from "./baseCommit.js";

// The task is part of the run's memory like every other input: recorded once, read back on
// resume. Resume commands therefore carry no task text — pasted back into a shell, a task
// holding quotes, backticks or `$` broke the command or ran as one. The file wins over
// command-line text, so editing it is how a task is corrected mid-run.
export function resolveTaskDescription(requestedTaskDescription: string, specDirectory: string): string {
  const recordedTaskDescription = readSpecArtifact(specDirectory, taskFileName).trim();
  if (recordedTaskDescription !== "") {
    if (requestedTaskDescription !== "" && requestedTaskDescription.trim() !== recordedTaskDescription) {
      console.log(`task: using ${join(specDirectory, taskFileName)} — the command-line text differs and is ignored`);
    }
    return recordedTaskDescription;
  }
  if (requestedTaskDescription === "") {
    throw new Error(`no task recorded in ${join(specDirectory, taskFileName)} — pass the task description on the command line`);
  }
  writeSpecFile(specDirectory, taskFileName, `${requestedTaskDescription}\n`);
  return requestedTaskDescription;
}

export function nextSpecDirectoryName(workingDirectory: string, taskDescription: string): string {
  const specsRoot = join(workingDirectory, specsDirectoryName);
  const checkoutSpecNumbers = existsSync(specsRoot)
    ? readdirSync(specsRoot)
        .map((entry) => /^(\d{4})-/.exec(entry)?.[1])
        .filter((sequenceDigits): sequenceDigits is string => sequenceDigits !== undefined)
        .map(Number)
    : [];
  const highestExistingNumber = Math.max(
    0,
    ...checkoutSpecNumbers,
    ...existingRunBranchNumbers(workingDirectory),
    ...archivedRunNumbers(workingDirectory),
  );
  const sequenceNumber = String(highestExistingNumber + 1).padStart(4, "0");
  const slug = taskDescription
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `${sequenceNumber}-${slug}`;
}

// Where a run is: the setup steps before its first node, the two tool-less calls, then the
// node that is running. An interrupt's run-log outcome names it.
export type RunStep =
  | "worktree"
  | "setup"
  | "skills"
  | "spec folder"
  | "task"
  | "ticket context"
  | "base commit"
  | "route"
  | typeof ticketSummaryStepName
  | typeof requirementsRoutingStepName
  | PipelineNodeName;

export interface RunStepTracker {
  currentStep: RunStep;
}

export interface RunStartContext {
  executionDirectory: string;
  specDirectory: string;
  publishArchivePath: string | undefined;
  taskDescription: string;
}

interface RunStartOptions {
  worktreeEnabled: boolean;
  resumed: boolean;
  issueMarkdown?: string;
  issueExtrasMarkdown?: string;
  resumeRetryContextFileName?: string;
}

// Everything between spec-number assignment and the first stage. Each step names itself in
// the tracker before it runs, so a failure or a signal is recorded against the step it hit.
export function startRun(
  requestedTaskDescription: string,
  workingDirectory: string,
  specDirectoryName: string,
  runStartOptions: RunStartOptions,
  runStepTracker: RunStepTracker,
): RunStartContext {
  const { worktreeEnabled, resumed, issueMarkdown, issueExtrasMarkdown, resumeRetryContextFileName } = runStartOptions;
  let executionDirectory = workingDirectory;
  if (worktreeEnabled) {
    runStepTracker.currentStep = "worktree";
    const runWorktree = ensureRunWorktree(workingDirectory, specDirectoryName);
    executionDirectory = runWorktree.worktreePath;
    console.log(
      `worktree: ${runWorktree.worktreePath} (branch ${runBranchName(specDirectoryName)}` +
        `${runWorktree.worktreeAdded ? "" : ", reused"})`,
    );
    if (runWorktree.worktreeAdded) {
      runStepTracker.currentStep = "setup";
      runWorktreeSetupCommands(runWorktree.worktreePath);
    }
  }
  runStepTracker.currentStep = "skills";
  installStageSkillsAnnounced(executionDirectory);
  const publishArchivePath = worktreeEnabled
    ? join(archiveRootForRepository(workingDirectory), specDirectoryName)
    : undefined;

  // Working specs live next to the change they describe, in the run worktree, excluded
  // from the project and versioned in their own repository: they never reach the branch
  // (specs/0017). Removing the worktree removes them; only the summary outlives it.
  runStepTracker.currentStep = "spec folder";
  const specDirectory = specDirectoryPath(executionDirectory, specDirectoryName);
  if (resumed && executionDirectory !== workingDirectory) {
    const legacySpecMigration = migrateLegacySpecLayout(workingDirectory, executionDirectory, specDirectoryName);
    if (legacySpecMigration) console.log(`specs: ${legacySpecMigration} — now at ${specDirectory}`);
  }
  if (resumed) {
    if (!existsSync(specDirectory)) throw new Error(`spec directory not found: ${specDirectory}`);
    if (resumeRetryContextFileName && !existsSync(join(specDirectory, resumeRetryContextFileName))) {
      throw new Error(`--retry-context file not found in the spec directory: ${resumeRetryContextFileName}`);
    }
  }
  ensureSpecRepository(executionDirectory, specDirectory);
  runStepTracker.currentStep = "task";
  const taskDescription = resolveTaskDescription(requestedTaskDescription, specDirectory);
  if (!resumed) {
    if (issueMarkdown) {
      runStepTracker.currentStep = "ticket context";
      writeSpecFile(specDirectory, issueFileName, issueMarkdown);
      if (issueExtrasMarkdown) writeSpecFile(specDirectory, issueExtrasFileName, issueExtrasMarkdown);
    }
    runStepTracker.currentStep = "base commit";
    recordBaseCommit(specDirectory, executionDirectory);
  }
  return { executionDirectory, specDirectory, publishArchivePath, taskDescription };
}

interface RunLogContext {
  runStartedAt: Date;
  repositoryPath: string;
  specDirectoryName: string;
  taskDescription: string;
  complexityTier: ComplexityTier | undefined;
  routingDecision: RoutingDecision | undefined;
  requirementsRoutingDecision: RoutingDecision | undefined;
  ticketContextLog: RunLogTicketContext | null;
  resumedFromNode: PipelineNodeName | undefined;
  manualStages: string[] | undefined;
  escalationEvents: string[];
}

export function runLogLineFor(runLogContext: RunLogContext, outcome: string, stageResults: StageRunResult[]): RunLogEntry {
  return {
    schemaVersion: 1,
    runId: randomUUID(),
    startedAt: runLogContext.runStartedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    repositoryPath: runLogContext.repositoryPath,
    specDirectoryName: runLogContext.specDirectoryName,
    taskDescription: runLogContext.taskDescription,
    complexityTier: runLogContext.complexityTier ?? null,
    routing: runLogRatedRouting(runLogContext.routingDecision),
    requirementsRouting: runLogRatedRouting(runLogContext.requirementsRoutingDecision),
    ticketContext: runLogContext.ticketContextLog,
    resumedFromNode: runLogContext.resumedFromNode ?? null,
    manualStages: runLogContext.manualStages ?? null,
    outcome,
    escalations: runLogContext.escalationEvents,
    totalCostUsd: stageResults.reduce((runningTotal, stageResult) => runningTotal + stageResult.costUsd, 0),
    stages: runLogStageEntries(stageResults),
  };
}
