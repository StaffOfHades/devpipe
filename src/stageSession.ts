import { runHeadlessSession, type AgentSessionOptions, type StageTokenUsage } from "./agentSession.js";
import { buildStageHooks } from "./hooks.js";
import { stageEffortLevel } from "./router.js";
import { stageToolSet, type PipelineStageDefinition } from "./stages.js";

export interface StageRunResult {
  stageName: string;
  modelIdentifier: string;
  interactive: boolean;
  costUsd: number;
  durationMs: number;
  numTurns: number;
  resultText: string;
  endedEarlySubtype?: string;
  tokenUsage?: StageTokenUsage;
}

// What a stage's definition means as a session, headless or conversational: `tools` is what
// keeps every other schema out of context (principle 2), the hooks are the guardrails and the
// audit trail (principle 6). The turn cap is the headless session's alone.
export function stageSessionOptions(
  stageDefinition: PipelineStageDefinition,
  specDirectory: string,
  workingDirectory: string,
  gitCheckpointEnabled: boolean,
): AgentSessionOptions {
  return {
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
  };
}

// A capped or errored stage still returns: its gate reads the artifact it managed to write,
// and stageOutputHaltReason stops the run when it wrote none.
export async function runStage(
  stageDefinition: PipelineStageDefinition,
  modelIdentifier: string,
  stagePrompt: string,
  specDirectory: string,
  workingDirectory: string,
  gitCheckpointEnabled = true,
): Promise<StageRunResult> {
  const sessionOutcome = await runHeadlessSession({
    sessionName: stageDefinition.stageName,
    modelIdentifier,
    workingDirectory,
    prompt: stagePrompt,
    sessionOptions: {
      ...stageSessionOptions(stageDefinition, specDirectory, workingDirectory, gitCheckpointEnabled),
      maxTurns: stageDefinition.maximumTurns,
    },
    showActivity: true,
  });
  return {
    stageName: stageDefinition.stageName,
    modelIdentifier,
    interactive: false,
    costUsd: sessionOutcome.costUsd,
    durationMs: sessionOutcome.durationMs,
    numTurns: sessionOutcome.numTurns,
    resultText: sessionOutcome.resultText,
    endedEarlySubtype: sessionOutcome.endedEarlySubtype,
    tokenUsage: sessionOutcome.tokenUsage,
  };
}
