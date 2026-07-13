import { query } from "@anthropic-ai/claude-agent-sdk";

export type ComplexityTier = "trivial" | "standard" | "deep";

export const complexityTiers: ComplexityTier[] = ["trivial", "standard", "deep"];

const modelEscalationLadder = ["claude-haiku-4-5-20251001", "claude-sonnet-4-6", "claude-opus-4-8"];

export const routerModelIdentifier = "claude-haiku-4-5-20251001";

const stageModelTable: Record<string, Record<ComplexityTier, string>> = {
  plan: {
    trivial: "claude-sonnet-4-6",
    standard: "claude-sonnet-4-6",
    deep: "claude-opus-4-8",
  },
  research: {
    trivial: "claude-sonnet-4-6",
    standard: "claude-sonnet-4-6",
    deep: "claude-sonnet-4-6",
  },
  "web-research": {
    trivial: "claude-sonnet-4-6",
    standard: "claude-sonnet-4-6",
    deep: "claude-sonnet-4-6",
  },
  implement: {
    trivial: "claude-sonnet-4-6",
    standard: "claude-opus-4-8",
    deep: "claude-opus-4-8",
  },
  review: {
    trivial: "claude-sonnet-4-6",
    standard: "claude-opus-4-8",
    deep: "claude-opus-4-8",
  },
  "merge-request": {
    trivial: "claude-haiku-4-5-20251001",
    standard: "claude-haiku-4-5-20251001",
    deep: "claude-haiku-4-5-20251001",
  },
};

export function modelForStageAtTier(stageName: string, complexityTier: ComplexityTier): string {
  const tierRow = stageModelTable[stageName];
  if (!tierRow) throw new Error(`no model routing row for stage: ${stageName}`);
  return tierRow[complexityTier];
}

export function escalateModelIdentifier(modelIdentifier: string): string {
  const ladderIndex = modelEscalationLadder.indexOf(modelIdentifier);
  if (ladderIndex === -1 || ladderIndex === modelEscalationLadder.length - 1) return modelIdentifier;
  return modelEscalationLadder[ladderIndex + 1];
}

export function parseComplexityTier(routerOutput: string): ComplexityTier {
  const complexityLine = routerOutput
    .split("\n")
    .find((line) => line.trimStart().startsWith("COMPLEXITY:"));
  const tierCandidate = complexityLine?.split(":")[1]?.trim().toLowerCase();
  return complexityTiers.includes(tierCandidate as ComplexityTier)
    ? (tierCandidate as ComplexityTier)
    : "standard";
}

const routerSystemPrompt =
  "You route development tasks to a complexity tier. Do not attempt to perform, plan, or " +
  "investigate the task itself. Reply immediately with exactly one line and nothing " +
  "else: COMPLEXITY: trivial, COMPLEXITY: standard, or COMPLEXITY: deep. " +
  "trivial: a small mechanical change with unambiguous requirements, one or two files. " +
  "standard: a typical feature or fix touching a few files. " +
  "deep: ambiguous requirements, an architectural or cross-cutting change, or unfamiliar territory. " +
  "When torn between two tiers, always pick the higher one.";

export interface ComplexityClassification {
  complexityTier: ComplexityTier;
  costUsd: number;
  durationMs: number;
}

export async function classifyTaskComplexity(
  taskDescription: string,
  workingDirectory: string,
): Promise<ComplexityClassification> {
  const routerStartTime = Date.now();
  let resultText = "";
  let costUsd = 0;

  for await (const message of query({
    prompt: `Task: ${taskDescription}`,
    options: {
      cwd: workingDirectory,
      model: routerModelIdentifier,
      systemPrompt: routerSystemPrompt,
      allowedTools: [],
      disallowedTools: ["*"],
      maxTurns: 2,
    },
  })) {
    if (message.type === "result") {
      resultText = "result" in message ? String(message.result ?? "") : "";
      costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
    }
  }

  return {
    complexityTier: parseComplexityTier(resultText),
    costUsd,
    durationMs: Date.now() - routerStartTime,
  };
}
