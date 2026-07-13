import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface RunLogStageEntry {
  stageName: string;
  modelIdentifier: string;
  interactive: boolean;
  costUsd: number;
  durationMs: number;
  numTurns: number;
}

export interface RunLogEntry {
  schemaVersion: 1;
  runId: string;
  startedAt: string;
  finishedAt: string;
  repositoryPath: string;
  specDirectoryName: string;
  taskDescription: string;
  complexityTier: string | null;
  resumedFromNode: string | null;
  manualStages: string[] | null;
  outcome: string;
  escalations: string[];
  totalCostUsd: number;
  stages: RunLogStageEntry[];
}

export function runLogFilePath(): string {
  return process.env.DEVPIPE_RUN_LOG ?? join(homedir(), ".devpipe", "runs.jsonl");
}

export function appendRunLogEntry(runLogEntry: RunLogEntry): void {
  const logFilePath = runLogFilePath();
  try {
    mkdirSync(dirname(logFilePath), { recursive: true });
    appendFileSync(logFilePath, `${JSON.stringify(runLogEntry)}\n`);
  } catch (appendError) {
    const failureMessage = appendError instanceof Error ? appendError.message : String(appendError);
    console.log(`run-log: failed to append to ${logFilePath} — ${failureMessage}`);
  }
}
