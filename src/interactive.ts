import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { createInterface } from "node:readline/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { locateUnresolvedMarkerLines, wrappedMarkerHint, type UnresolvedMarkerLine } from "./specFormat.js";
import { stageToolSet, type PipelineStageDefinition } from "./stages.js";
import type { StageRunResult } from "./pipeline.js";
import { buildStageHooks } from "./hooks.js";
import { paint, StageProgress } from "./terminal.js";
import { claudeExecutableOptions, UsageLimitWatcher } from "./claudeCli.js";
import { stageEffortLevel } from "./router.js";
import { stageTokenUsageFromResult, type StageTokenUsage } from "./runLog.js";

const approvalKeyword = "approve";
const stopKeyword = "stop";

// What the human is offered follows from the document, not from the chat. "approve" always
// means "accept this file as it stands", so the prompt names the file and offers approval
// only when there is one to accept: before the stage has written it, or while it holds
// unresolved OPEN: lines, the prompt just asks for a reply and "approve" is refused without
// a model turn. "stop" leaves such a session; the pipeline then halts with a resume command.
export type DocumentState = "not-written" | "open-questions" | "approvable";
export type HumanReplyAction = "approve" | "stop" | "approve-refused" | "send" | "empty";

export function documentState(documentExists: boolean, openQuestionCount: number): DocumentState {
  if (!documentExists) return "not-written";
  return openQuestionCount > 0 ? "open-questions" : "approvable";
}

export function interpretHumanReply(humanReply: string, state: DocumentState): HumanReplyAction {
  const normalizedReply = humanReply.trim().toLowerCase();
  if (normalizedReply === "") return "empty";
  if (normalizedReply === approvalKeyword) return state === "approvable" ? "approve" : "approve-refused";
  if (normalizedReply === stopKeyword && state !== "approvable") return "stop";
  return "send";
}

export function humanPromptText(stageName: string, documentName: string, state: DocumentState, openQuestionCount: number): string {
  if (state === "not-written") return `[${stageName}] reply ›`;
  if (state === "open-questions") {
    const questionNoun = openQuestionCount === 1 ? "the open question" : `the ${openQuestionCount} open questions`;
    return `[${stageName}] answer ${questionNoun} (by number is fine), or type "${stopKeyword}" to halt with them open ›`;
  }
  return `[${stageName}] reply, or type "${approvalKeyword}" to accept ${documentName} as it stands ›`;
}

export function approvalRefusalText(documentName: string, state: DocumentState, openQuestionCount: number): string {
  return state === "not-written"
    ? `nothing to approve yet — ${documentName} has not been written; reply, or type "${stopKeyword}" to halt`
    : `${openQuestionCount} open question(s) remain in ${documentName} — answer them, or type "${stopKeyword}"`;
}

export function unresolvedOpenQuestions(documentPath: string): UnresolvedMarkerLine[] {
  return existsSync(documentPath) ? locateUnresolvedMarkerLines(readFileSync(documentPath, "utf8"), "OPEN:") : [];
}

// Numbered for "answer by number"; the file:line is what lets the human find a question the
// gate counts but the prose never meant to ask.
export function openQuestionListLines(documentName: string, openQuestionLines: UnresolvedMarkerLine[]): string[] {
  return openQuestionLines.flatMap((openQuestionLine, questionIndex) => [
    `  ${questionIndex + 1}. ${documentName}:${openQuestionLine.lineNumber}  ${openQuestionLine.text.slice(0, 160)}`,
    ...(openQuestionLine.startsWrappedLine ? [`     ${wrappedMarkerHint}`] : []),
  ]);
}

let sdkTeardownNoiseFilterInstalled = false;

function installSdkTeardownNoiseFilter(): void {
  if (sdkTeardownNoiseFilterInstalled) return;
  sdkTeardownNoiseFilterInstalled = true;
  process.on("unhandledRejection", (rejectionReason) => {
    const isSdkTeardownNoise =
      rejectionReason instanceof Error && rejectionReason.message === "Operation aborted";
    if (!isSdkTeardownNoise) throw rejectionReason;
  });
}

function humanTurnMessage(messageText: string): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content: messageText },
    parent_tool_use_id: null,
  };
}

export async function runInteractiveStage(
  stageDefinition: PipelineStageDefinition,
  modelIdentifier: string,
  initialPrompt: string,
  specDirectory: string,
  workingDirectory: string,
  gitCheckpointEnabled = true,
): Promise<StageRunResult> {
  const stageStartTime = Date.now();
  let costUsd = 0;
  let numTurns = 0;
  let resultText = "";
  let tokenUsage: StageTokenUsage | undefined;

  // Handshake between the SDK message stream and the readline generator: the
  // stream increments completedTurnCount when an agent turn's result message
  // arrives, and the generator awaits that signal before prompting the human,
  // so the prompt never interleaves with streaming agent output. Two counters
  // (not a boolean) so a turn completing while the human is still typing is
  // consumed on the next iteration instead of lost.
  let completedTurnCount = 0;
  let consumedTurnCount = 0;
  let notifyTurnCompletion: (() => void) | undefined;

  async function waitForTurnCompletion(): Promise<void> {
    while (completedTurnCount <= consumedTurnCount) {
      await new Promise<void>((resolve) => {
        notifyTurnCompletion = resolve;
      });
    }
    consumedTurnCount += 1;
  }

  installSdkTeardownNoiseFilter();
  const readlineInterface = createInterface({ input: process.stdin, output: process.stdout });
  // In a TTY readline takes Ctrl+C itself (raw mode); re-raised on the process, it reaches the
  // run's interrupt listener, which logs the run and exits.
  readlineInterface.on("SIGINT", () => process.kill(process.pid, "SIGINT"));
  let sessionApproved = false;
  const usageLimitWatcher = new UsageLimitWatcher();
  // The agent's replies print in full for the human to read, so the progress view only
  // adds tool activity; it stands down while the human types.
  const stageProgress = new StageProgress(stageDefinition.stageName, workingDirectory, false);
  stageProgress.start();

  async function* humanConversation(): AsyncGenerator<SDKUserMessage> {
    yield humanTurnMessage(initialPrompt);
    while (true) {
      await waitForTurnCompletion();
      if (usageLimitWatcher.limitReached) return;
      let humanReply = "";
      let replyAction: HumanReplyAction = "empty";
      while (replyAction === "empty" || replyAction === "approve-refused") {
        const documentName = stageDefinition.outputArtifact;
        const documentPath = join(specDirectory, documentName);
        const openQuestionLines = unresolvedOpenQuestions(documentPath);
        const state = documentState(existsSync(documentPath), openQuestionLines.length);
        if (openQuestionLines.length > 0 && replyAction === "empty" && humanReply === "") {
          console.log(`\n${paint(`open in ${documentName}:`, "yellow", "bold")}`);
          for (const listLine of openQuestionListLines(documentName, openQuestionLines)) console.log(paint(listLine, "yellow"));
        }
        humanReply = (
          await readlineInterface.question(
            `\n${paint("you", "green", "bold")} ${paint(humanPromptText(stageDefinition.stageName, documentName, state, openQuestionLines.length), "green")} `,
          )
        ).trim();
        replyAction = interpretHumanReply(humanReply, state);
        if (replyAction === "approve-refused") {
          console.log(paint(`  ${approvalRefusalText(documentName, state, openQuestionLines.length)}`, "yellow"));
        }
      }
      if (replyAction === "approve" || replyAction === "stop") {
        sessionApproved = true;
        return;
      }
      stageProgress.start();
      yield humanTurnMessage(humanReply);
    }
  }

  try {
    for await (const message of query({
      prompt: humanConversation(),
      options: {
        ...claudeExecutableOptions(),
        cwd: workingDirectory,
        model: modelIdentifier,
        effort: stageEffortLevel,
        systemPrompt: stageDefinition.systemPrompt,
        allowedTools: stageDefinition.allowedTools,
        disallowedTools: stageDefinition.disallowedTools,
        mcpServers: stageDefinition.mcpServers,
        tools: stageToolSet(stageDefinition),
        permissionMode: "acceptEdits",
        settingSources: ["project"],
        hooks: buildStageHooks(
          stageDefinition.stageName,
          workingDirectory,
          specDirectory,
          stageDefinition.writeScope,
          gitCheckpointEnabled,
        ),
      },
    })) {
      usageLimitWatcher.observe(message);
      stageProgress.observe(message);
      if (message.type === "assistant") {
        for (const contentBlock of message.message.content) {
          if (contentBlock.type === "text") {
            stageProgress.print(`\n${paint("● ai", "blue", "bold")}\n${contentBlock.text}`);
          }
        }
      }
      if (message.type === "result") {
        stageProgress.pause();
        resultText = "result" in message ? String(message.result ?? "") : "";
        costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
        numTurns = "num_turns" in message ? Number(message.num_turns ?? 0) : 0;
        tokenUsage = stageTokenUsageFromResult(message) ?? tokenUsage;
        completedTurnCount += 1;
        notifyTurnCompletion?.();
      }
    }
  } catch (sessionError) {
    // Approval ends the input generator mid-stream; the SDK may surface that
    // as an error on the closed connection. Only rethrow when the session
    // died before the human approved.
    if (!sessionApproved && !usageLimitWatcher.limitReached) throw sessionError;
  } finally {
    stageProgress.stop();
    readlineInterface.close();
  }
  if (usageLimitWatcher.limitReached) throw usageLimitWatcher.limitError(stageDefinition.stageName, modelIdentifier, costUsd);

  return {
    stageName: stageDefinition.stageName,
    modelIdentifier,
    interactive: true,
    costUsd,
    durationMs: Date.now() - stageStartTime,
    numTurns,
    resultText,
    tokenUsage,
  };
}
