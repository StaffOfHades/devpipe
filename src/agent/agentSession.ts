import { query, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeExecutableOptions, UsageLimitWatcher } from "./claudeCli.js";
import { paint, StageProgress } from "../platform/terminal.js";

const tokenUsageKinds = [
  "inputTokens",
  "outputTokens",
  "thinkingTokens",
  "cacheReadInputTokens",
  "cacheCreationInputTokens",
] as const;

// Cost blends four differently priced quantities; these are the quantities. Summed over
// every model the stage's session used. thinkingTokens are already inside outputTokens.
export type StageTokenUsage = Record<(typeof tokenUsageKinds)[number], number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function carriesModelUsage(resultMessage: unknown): resultMessage is { modelUsage: Record<string, unknown> } {
  return isRecord(resultMessage) && isRecord(resultMessage.modelUsage);
}

// Reads the SDK result message's per-model usage. In a streaming-input (interactive)
// session each result carries the running total, so the latest result is the stage's total.
export function stageTokenUsageFromResult(resultMessage: unknown): StageTokenUsage | undefined {
  if (!carriesModelUsage(resultMessage)) return undefined;
  const usageOfEachModel = Object.values(resultMessage.modelUsage).filter(isRecord);
  if (usageOfEachModel.length === 0) return undefined;
  const totalUsage: StageTokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
  for (const usageOfOneModel of usageOfEachModel) {
    for (const tokenKind of tokenUsageKinds) totalUsage[tokenKind] += Number(usageOfOneModel[tokenKind] ?? 0);
  }
  return totalUsage;
}

export type AgentSessionOptions = Omit<Options, "cwd" | "model" | "pathToClaudeCodeExecutable">;

// devpipe's one call to the SDK's query() (principle 5): a harness swap replaces this file
// and the option shapes its callers build, nothing else.
export function openAgentSession(
  prompt: string | AsyncIterable<SDKUserMessage>,
  modelIdentifier: string,
  workingDirectory: string,
  sessionOptions: AgentSessionOptions,
): ReturnType<typeof query> {
  return query({
    prompt,
    options: { ...claudeExecutableOptions(), cwd: workingDirectory, model: modelIdentifier, ...sessionOptions },
  });
}

export interface AgentSessionOutcome {
  resultText: string;
  costUsd: number;
  numTurns: number;
  durationMs: number;
  endedEarlySubtype?: string;
  tokenUsage?: StageTokenUsage;
}

export interface HeadlessSessionRequest {
  // The progress label, and the name a usage-limit halt reports.
  sessionName: string;
  modelIdentifier: string;
  workingDirectory: string;
  prompt: string;
  sessionOptions: AgentSessionOptions;
  // A stage session logs its tool use and replies as it goes and says when it ends early; a
  // tool-less call shows only the status line.
  showActivity: boolean;
}

// One session run to its result with no human in it. A session that dies on the usage limit
// throws UsageLimitReachedError whether the SDK ended the stream or threw; any other failure
// is rethrown as it came. An early end is reported, never thrown: the caller's gate decides.
export async function runHeadlessSession(sessionRequest: HeadlessSessionRequest): Promise<AgentSessionOutcome> {
  const { sessionName, modelIdentifier, workingDirectory, prompt, sessionOptions, showActivity } = sessionRequest;
  const sessionStartTime = Date.now();
  let resultText = "";
  let costUsd = 0;
  let numTurns = 0;
  let endedEarlySubtype: string | undefined;
  let tokenUsage: StageTokenUsage | undefined;
  const usageLimitWatcher = new UsageLimitWatcher();
  const sessionProgress = new StageProgress(sessionName, workingDirectory);
  sessionProgress.start();

  try {
    for await (const message of openAgentSession(prompt, modelIdentifier, workingDirectory, sessionOptions)) {
      usageLimitWatcher.observe(message);
      if (showActivity) sessionProgress.observe(message);
      if (message.type === "result") {
        resultText = "result" in message ? String(message.result ?? "") : "";
        costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
        numTurns = "num_turns" in message ? Number(message.num_turns ?? 0) : 0;
        tokenUsage = stageTokenUsageFromResult(message);
        if (message.subtype !== "success") {
          endedEarlySubtype = message.subtype;
          if (showActivity) sessionProgress.print(paint(`  ■ stage ended early: ${message.subtype}`, "yellow", "bold"));
        }
      }
    }
  } catch (sessionError) {
    if (!usageLimitWatcher.limitReached) throw sessionError;
  } finally {
    sessionProgress.stop();
  }
  if (usageLimitWatcher.limitReached) throw usageLimitWatcher.limitError(sessionName, modelIdentifier, costUsd);

  return { resultText, costUsd, numTurns, durationMs: Date.now() - sessionStartTime, endedEarlySubtype, tokenUsage };
}

export interface ToolLessCallRequest {
  callName: string;
  modelIdentifier: string;
  workingDirectory: string;
  prompt: string;
  systemPrompt: string;
}

// The router's and the ticket summary's shape: one answer, no tools, no MCP server, no
// project settings.
export function runToolLessCall(callRequest: ToolLessCallRequest): Promise<AgentSessionOutcome> {
  const { callName, modelIdentifier, workingDirectory, prompt, systemPrompt } = callRequest;
  return runHeadlessSession({
    sessionName: callName,
    modelIdentifier,
    workingDirectory,
    prompt,
    sessionOptions: { systemPrompt, allowedTools: [], disallowedTools: ["*"], maxTurns: 2 },
    showActivity: false,
  });
}
