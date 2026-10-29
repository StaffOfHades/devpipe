import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { stageToolSet, type PipelineStageDefinition } from "./stages.js";
import type { StageRunResult } from "./pipeline.js";
import { buildStageHooks } from "./hooks.js";
import { paint, StageProgress } from "./terminal.js";
import { claudeExecutableOptions, UsageLimitWatcher } from "./claudeCli.js";
import { stageEffortLevel } from "./router.js";

const approvalKeyword = "approve";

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
      while (humanReply === "") {
        humanReply = (
          await readlineInterface.question(
            `\n${paint("you", "green", "bold")} ${paint(`[${stageDefinition.stageName}] reply to adjust, or type "${approvalKeyword}" to accept ›`, "green")} `,
          )
        ).trim();
      }
      if (humanReply.toLowerCase() === approvalKeyword) {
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
  };
}
