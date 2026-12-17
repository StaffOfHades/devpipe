import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ContextLevel, ContextSufficiency, RatedFileName, RoutingDecision, RoutingSource } from "./routerInput.js";
import type { ComplexityTier } from "./router.js";

// Cost blends four differently priced quantities; these are the quantities. Summed over
// every model the stage's session used. thinkingTokens are already inside outputTokens.
export interface StageTokenUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

// Reads the SDK result message's per-model usage. In a streaming-input (interactive)
// session each result carries the running total, so the latest result is the stage's total.
export function stageTokenUsageFromResult(resultMessage: unknown): StageTokenUsage | undefined {
  const modelUsage = (resultMessage as { modelUsage?: Record<string, Partial<StageTokenUsage>> }).modelUsage;
  if (!modelUsage || Object.keys(modelUsage).length === 0) return undefined;
  const totalUsage: StageTokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
  for (const usageOfOneModel of Object.values(modelUsage)) {
    for (const tokenKind of Object.keys(totalUsage) as Array<keyof StageTokenUsage>) {
      totalUsage[tokenKind] += Number(usageOfOneModel[tokenKind] ?? 0);
    }
  }
  return totalUsage;
}

export interface RunLogStageEntry {
  stageName: string;
  modelIdentifier: string;
  interactive: boolean;
  costUsd: number;
  durationMs: number;
  numTurns: number;
  // The SDK result subtype when the stage did not end in success (turn cap, execution error).
  endedEarly: string | null;
  // Absent on lines written before the field existed; null when the session reported no
  // usage (the router, a crashed stage).
  tokenUsage: StageTokenUsage | null;
}

export interface RunLogRouting {
  source: RoutingSource;
  givenContextLevel: ContextLevel | null;
  // Absent on lines written before specs/0031; null when no file was rated.
  ratedFileName: RatedFileName | null;
  judgedContextLevel: ContextLevel | null;
  contextSufficiency: ContextSufficiency | null;
  contextWhy: string | null;
  // Absent on lines written before specs/0032 and on review and tickets lines: the tier this
  // rating picked. Under source "recorded" (a resume) no rating happened: it is the tier read
  // from complexity.md line 1, the one in force.
  complexityTier?: ComplexityTier;
}

export type TicketSummaryOutcome = "written" | "over-limit" | "failed" | "usage-limit" | "interrupted" | "not-triggered";

// Every ticket-context cap that omitted or truncated, plus what the summary step did
// (specs/0031 AC6c). summaryRatio is the written summary's share of its input, unrounded.
export interface RunLogTicketContext {
  omittedCommentCount: number;
  omittedChildCount: number;
  omittedLinkedCount: number;
  omittedRemoteLinkCount: number;
  truncatedTextCount: number;
  summaryOutcome: TicketSummaryOutcome;
  summaryRatio: number | null;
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
  // Absent on lines written before specs/0022; null when the run ended before routing resolved.
  routing: RunLogRouting | null;
  // Absent on lines written before specs/0032 and on review and tickets lines; null when no
  // second rating was asked this invocation. A held rating appears here, never in complexityTier.
  requirementsRouting?: RunLogRouting | null;
  // Absent on lines written before specs/0031; null when nothing was fetched this invocation
  // (no --issue, or a resume).
  ticketContext?: RunLogTicketContext | null;
  resumedFromNode: string | null;
  manualStages: string[] | null;
  outcome: string;
  escalations: string[];
  totalCostUsd: number;
  stages: RunLogStageEntry[];
}

// The one mapping from a stage result to its log line, shared by every run-log writer.
export function runLogStageEntries(
  stageResults: Array<
    Omit<RunLogStageEntry, "endedEarly" | "tokenUsage"> & { endedEarlySubtype?: string; tokenUsage?: StageTokenUsage }
  >,
): RunLogStageEntry[] {
  return stageResults.map(
    ({ stageName, modelIdentifier, interactive, costUsd, durationMs, numTurns, endedEarlySubtype, tokenUsage }) => ({
      stageName,
      modelIdentifier,
      interactive,
      costUsd,
      durationMs,
      numTurns,
      endedEarly: endedEarlySubtype ?? null,
      tokenUsage: tokenUsage ?? null,
    }),
  );
}

// The one mapping from a routing decision to its log fields, shared by every run-log writer.
export function runLogRouting(routingDecision: RoutingDecision | undefined): RunLogRouting | null {
  if (routingDecision === undefined) return null;
  return {
    source: routingDecision.source,
    givenContextLevel: routingDecision.givenContextLevel,
    ratedFileName: routingDecision.ratedFileName,
    judgedContextLevel: routingDecision.selfReport?.judgedContextLevel ?? null,
    contextSufficiency: routingDecision.selfReport?.contextSufficiency ?? null,
    contextWhy: routingDecision.selfReport?.contextWhy ?? null,
  };
}

// The pipeline's two ratings name their tier: the top-level complexityTier is only the one in force.
export function runLogRatedRouting(routingDecision: RoutingDecision | undefined): RunLogRouting | null {
  const routing = runLogRouting(routingDecision);
  return routing === null || routingDecision === undefined ? null : { ...routing, complexityTier: routingDecision.complexityTier };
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
