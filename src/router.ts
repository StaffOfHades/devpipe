import { query, type EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import { loadPromptFile } from "./prompts.js";
import { StageProgress } from "./terminal.js";
import { claudeExecutableOptions, UsageLimitWatcher } from "./claudeCli.js";
import { parseRouterSelfReport, renderRouterPrompt, type RouterInput, type RouterSelfReport } from "./routerInput.js";
import type { StageName } from "./stages.js";

export const complexityTiers = ["trivial", "standard", "deep"] as const;

export type ComplexityTier = (typeof complexityTiers)[number];

export const haikuModelIdentifier = "claude-haiku-5-5";
export const sonnetModelIdentifier = "claude-sonnet-5-5";
export const opusModelIdentifier = "claude-opus-5-5";
// Fable is the top rung reachable only by human-approved escalation — it must
// never appear in stageModelTable, so no tier routes to it by default.
export const fableModelIdentifier = "claude-fable-5-2";

export const modelEscalationLadder = [
  haikuModelIdentifier,
  sonnetModelIdentifier,
  opusModelIdentifier,
  fableModelIdentifier,
];

export const routerModelIdentifier = haikuModelIdentifier;

// Opus 5.5 and Haiku 5.5 default to medium effort where the 4.x models the stage
// prompts were tuned on ran at high; pinning it keeps a model swap from silently
// reasoning less. The router keeps the model default — a one-line rating.
export const stageEffortLevel: EffortLevel = "high";

const stageModelTable: Record<StageName, Record<ComplexityTier, string>> = {
  plan: {
    trivial: sonnetModelIdentifier,
    standard: sonnetModelIdentifier,
    deep: opusModelIdentifier,
  },
  research: {
    trivial: sonnetModelIdentifier,
    standard: sonnetModelIdentifier,
    deep: sonnetModelIdentifier,
  },
  "web-research": {
    trivial: sonnetModelIdentifier,
    standard: sonnetModelIdentifier,
    deep: sonnetModelIdentifier,
  },
  solution: {
    trivial: sonnetModelIdentifier,
    standard: sonnetModelIdentifier,
    deep: opusModelIdentifier,
  },
  // Trivial runs skip tdd in code; the row exists so the table stays total. tdd writes
  // implement's gate, so it gets implement's model (upward bias, design direction 4).
  tdd: {
    trivial: sonnetModelIdentifier,
    standard: opusModelIdentifier,
    deep: opusModelIdentifier,
  },
  implement: {
    trivial: sonnetModelIdentifier,
    standard: opusModelIdentifier,
    deep: opusModelIdentifier,
  },
  review: {
    trivial: sonnetModelIdentifier,
    standard: opusModelIdentifier,
    deep: opusModelIdentifier,
  },
  "merge-request": {
    trivial: haikuModelIdentifier,
    standard: haikuModelIdentifier,
    deep: haikuModelIdentifier,
  },
  tickets: {
    trivial: sonnetModelIdentifier,
    standard: sonnetModelIdentifier,
    deep: opusModelIdentifier,
  },
};

export function modelForStageAtTier(stageName: StageName, complexityTier: ComplexityTier): string {
  const tierRow = stageModelTable[stageName];
  if (!tierRow) throw new Error(`no model routing row for stage: ${stageName}`);
  return tierRow[complexityTier];
}

export type EscalationDecision =
  | { decision: "escalate"; nextModelIdentifier: string }
  | { decision: "approval-required"; nextModelIdentifier: string }
  | { decision: "at-top" };

// Escalation policy: at most one rung above the run's starting model happens
// automatically, and no automatic step ever enters fable — anything further
// halts the run for the human to approve via --implement-model. A starting
// model off the ladder (a custom override) gets no automatic rungs at all.
export function resolveEscalationStep(
  currentModelIdentifier: string,
  startingModelIdentifier: string,
): EscalationDecision {
  const currentLadderIndex = modelEscalationLadder.indexOf(currentModelIdentifier);
  if (currentLadderIndex === -1 || currentLadderIndex === modelEscalationLadder.length - 1) {
    return { decision: "at-top" };
  }
  const nextModelIdentifier = modelEscalationLadder[currentLadderIndex + 1];
  const startingLadderIndex = modelEscalationLadder.indexOf(startingModelIdentifier);
  const nextStepStaysWithinOneRungOfStart =
    startingLadderIndex !== -1 && currentLadderIndex + 1 - startingLadderIndex <= 1;
  if (!nextStepStaysWithinOneRungOfStart || nextModelIdentifier === fableModelIdentifier) {
    return { decision: "approval-required", nextModelIdentifier };
  }
  return { decision: "escalate", nextModelIdentifier };
}

export type RetryDecision = EscalationDecision | { decision: "retry-same-model" };

// A gate failure that would need permission to climb gets one retry on the model it is
// already on first — once per run. Without it the feedback loop never ran at standard and
// deep tier: implement starts on opus, the next rung is fable, so the first
// REQUEST_CHANGES halted the run even over a one-line fix the same model could make.
export function resolveRetryStep(
  currentModelIdentifier: string,
  startingModelIdentifier: string,
  sameModelRetrySpent: boolean,
): RetryDecision {
  const escalationStep = resolveEscalationStep(currentModelIdentifier, startingModelIdentifier);
  return escalationStep.decision === "approval-required" && !sameModelRetrySpent
    ? { decision: "retry-same-model" }
    : escalationStep;
}

export function parseComplexityTier(routerOutput: string): ComplexityTier {
  const complexityLine = routerOutput
    .split("\n")
    .find((line) => line.trimStart().startsWith("COMPLEXITY:"));
  const tierCandidate = complexityLine?.split(":")[1]?.trim().toLowerCase();
  // Unparseable router output falls back to standard, not trivial: routing
  // is deliberately biased upward because an under-provisioned model that
  // fails a gate costs more than an over-provisioned one.
  return isComplexityTier(tierCandidate) ? tierCandidate : "standard";
}

// The eval harness's strict reading of a router answer: unlike parseComplexityTier
// it reports an unparseable or ambiguous answer instead of hiding it behind the
// standard fallback, so a router eval cannot pass by luck when standard is expected.
export interface ComplexityAnswerReading {
  complexityTier: ComplexityTier | null;
  complexityLineCount: number;
}

export function isComplexityTier(candidate: unknown): candidate is ComplexityTier {
  return complexityTiers.includes(candidate as ComplexityTier);
}

// Signed: positive when toTier is above fromTier.
export function complexityTierRungDistance(fromTier: ComplexityTier, toTier: ComplexityTier): number {
  return complexityTiers.indexOf(toTier) - complexityTiers.indexOf(fromTier);
}

export function parseComplexityAnswer(answerText: string): ComplexityAnswerReading {
  const complexityLines = answerText.split("\n").filter((line) => line.trimStart().startsWith("COMPLEXITY:"));
  const tierCandidate = complexityLines[0]?.split(":")[1]?.trim().toLowerCase();
  return {
    complexityTier: complexityLines.length === 1 && isComplexityTier(tierCandidate) ? tierCandidate : null,
    complexityLineCount: complexityLines.length,
  };
}

const routerSystemPrompt = loadPromptFile("router.md");
// Its own file, so the first pass's system prompt stays the untouched control (specs/0032).
export const requirementsRouterSystemPrompt = loadPromptFile("router-requirements.md");
export const requirementsRoutingStepName = "route-requirements";

export interface ComplexityClassification {
  complexityTier: ComplexityTier;
  costUsd: number;
  durationMs: number;
  // Optional so a classifier that reports nothing (a test stub) records as unreported.
  selfReport?: RouterSelfReport;
}

// The second pass reads strictly: null is an unparseable answer, which halts the run (AC17a).
export interface RequirementsClassification extends Omit<ComplexityClassification, "complexityTier"> {
  complexityTier: ComplexityTier | null;
}

export interface RouterAnswer {
  answerText: string;
  costUsd: number;
  durationMs: number;
}

export async function askRouter(
  routerInput: RouterInput,
  workingDirectory: string,
  systemPrompt: string = routerSystemPrompt,
  callName = "route",
): Promise<RouterAnswer> {
  const routerStartTime = Date.now();
  let answerText = "";
  let costUsd = 0;
  const usageLimitWatcher = new UsageLimitWatcher();
  const routerProgress = new StageProgress(callName, workingDirectory);
  routerProgress.start();

  try {
    for await (const message of query({
      prompt: renderRouterPrompt(routerInput),
      options: {
        ...claudeExecutableOptions(),
        cwd: workingDirectory,
        model: routerModelIdentifier,
        systemPrompt,
        allowedTools: [],
        disallowedTools: ["*"],
        maxTurns: 2,
      },
    })) {
      usageLimitWatcher.observe(message);
      if (message.type === "result") {
        answerText = "result" in message ? String(message.result ?? "") : "";
        costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
      }
    }
  } finally {
    routerProgress.stop();
  }
  // Without this, an empty result text parses to the router's upward-biased
  // default and the run would carry on into the same limit at the plan stage.
  if (usageLimitWatcher.limitReached) throw usageLimitWatcher.limitError(callName, routerModelIdentifier, costUsd);

  return { answerText, costUsd, durationMs: Date.now() - routerStartTime };
}

export async function classifyTaskComplexity(
  routerInput: RouterInput,
  workingDirectory: string,
): Promise<ComplexityClassification> {
  const routerAnswer = await askRouter(routerInput, workingDirectory);
  return {
    complexityTier: parseComplexityTier(routerAnswer.answerText),
    costUsd: routerAnswer.costUsd,
    durationMs: routerAnswer.durationMs,
    selfReport: parseRouterSelfReport(routerAnswer.answerText),
  };
}

export async function classifyRequirementsComplexity(
  routerInput: RouterInput,
  workingDirectory: string,
): Promise<RequirementsClassification> {
  const routerAnswer = await askRouter(routerInput, workingDirectory, requirementsRouterSystemPrompt, requirementsRoutingStepName);
  return {
    complexityTier: parseComplexityAnswer(routerAnswer.answerText).complexityTier,
    costUsd: routerAnswer.costUsd,
    durationMs: routerAnswer.durationMs,
    selfReport: parseRouterSelfReport(routerAnswer.answerText),
  };
}
