import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UsageLimitReachedError } from "../agent/claudeCli.js";
import {
  classifyRequirementsComplexity,
  classifyTaskComplexity,
  complexityTierRungDistance,
  requirementsRoutingStepName,
  parseComplexityTier,
  routerModelIdentifier,
  type ComplexityTier,
} from "./router.js";
import type { StageRunResult } from "../stage/stageSession.js";
import { specFileEditedSinceCodeWrote, readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";
import { letPendingSignalArrive, rethrowRunInterruption } from "../platform/runInterruption.js";
import {
  approvedRouteTierRecordText,
  complexityRecordSettlesRouting,
  complexityRecordText,
  heldSecondRatingTier,
  requirementsRouterInput,
  twoRatingRecordText,
  type RouterInput,
  type RoutingDecision,
} from "./routerInput.js";
import { complexityFileName, requirementsFileName } from "../specification/specFileNames.js";

export async function resolveComplexityTier(
  routerInput: RouterInput,
  workingDirectory: string,
  specDirectory: string,
  stageResults: StageRunResult[],
  pinnedComplexityTier?: ComplexityTier,
  classifyTask: typeof classifyTaskComplexity = classifyTaskComplexity,
): Promise<RoutingDecision> {
  const complexityFilePath = join(specDirectory, complexityFileName);
  // The pin beats a recorded complexity.md, or a stale file in a resumed spec folder
  // would silently defeat it; complexity.md is rewritten so the folder tells the truth.
  if (pinnedComplexityTier !== undefined) {
    const pinnedDecision: RoutingDecision = {
      complexityTier: pinnedComplexityTier,
      source: "pinned",
      givenContextLevel: null,
      ratedFileName: null,
      selfReport: null,
    };
    writeSpecFile(specDirectory, complexityFileName, complexityRecordText(pinnedDecision));
    console.log(`route: ${pinnedComplexityTier} (pinned)`);
    return pinnedDecision;
  }
  if (existsSync(complexityFilePath)) {
    const recordedTier = parseComplexityTier(readFileSync(complexityFilePath, "utf8"));
    console.log(`route: ${recordedTier} (from complexity.md)`);
    return { complexityTier: recordedTier, source: "recorded", givenContextLevel: null, ratedFileName: null, selfReport: null };
  }
  const classification = await classifyTask(routerInput, workingDirectory);
  const routedDecision: RoutingDecision = {
    complexityTier: classification.complexityTier,
    source: "routed",
    givenContextLevel: routerInput.givenContextLevel,
    ratedFileName: routerInput.ratedFileName ?? null,
    selfReport: classification.selfReport ?? {
      judgedContextLevel: null,
      contextSufficiency: null,
      contextWhy: null,
    },
  };
  writeSpecFile(specDirectory, complexityFileName, complexityRecordText(routedDecision));
  stageResults.push({
    stageName: "route",
    modelIdentifier: routerModelIdentifier,
    interactive: false,
    costUsd: classification.costUsd,
    durationMs: classification.durationMs,
    numTurns: 1,
    resultText: classification.complexityTier,
  });
  const judgedContextLevel = routedDecision.selfReport?.judgedContextLevel;
  console.log(
    `route: ${classification.complexityTier} (router $${classification.costUsd.toFixed(4)}, ` +
      `${(classification.durationMs / 1000).toFixed(0)}s; context level ${routerInput.givenContextLevel} given, ` +
      `${judgedContextLevel ?? "unreported"} judged)`,
  );
  return routedDecision;
}

export interface RequirementsRoutingHalt {
  haltReason: string;
  detailLines: string[];
  // Added to the printed resume command: the held tier's approval.
  extraResumeFlags: string;
}

type RequirementsRouting =
  | { routing: "applied" | "held"; decision: RoutingDecision }
  | { routing: "failed"; haltReason: string };

// The record is the idempotence check (AC13): a second rating applied or held, or a pin, means
// no call; so does a hand-edited complexity.md (AC12), whose tier binds as written.
export function requirementsRoutingState(specDirectory: string, pinnedThisRun: boolean): "due" | "settled" | "hand-edited" {
  if (pinnedThisRun || !existsSync(join(specDirectory, requirementsFileName))) return "settled";
  const complexityRecord = readSpecArtifact(specDirectory, complexityFileName);
  if (complexityRecord === "" || complexityRecordSettlesRouting(complexityRecord)) return "settled";
  return specFileEditedSinceCodeWrote(specDirectory, complexityFileName) ? "hand-edited" : "due";
}

export function applyApprovedRouteTier(specDirectory: string, approvedTier: ComplexityTier): void {
  const complexityRecord = readSpecArtifact(specDirectory, complexityFileName);
  const heldTier = heldSecondRatingTier(complexityRecord);
  if (heldTier === undefined) {
    throw new Error(
      `--route-tier answers a held second rating, and ${join(specDirectory, complexityFileName)} holds none: ` +
        "resume without --route-tier, or set the tier on line 1 of complexity.md",
    );
  }
  writeSpecFile(specDirectory, complexityFileName, approvedRouteTierRecordText(complexityRecord, approvedTier));
  console.log(`route: ${approvedTier} approved with --route-tier (second rating ${heldTier} was held)`);
}

// Strict where the first pass is lenient (AC17a): a failed call or an answer without one valid
// COMPLEXITY line is a halt, never a fallback tier. An interrupt and a usage limit escape to
// the run's own catch; every other outcome is a paid call and gets its stage entry.
export async function resolveRequirementsTier(
  specDirectory: string,
  workingDirectory: string,
  firstTier: ComplexityTier,
  stageResults: StageRunResult[],
  classifyRequirements: typeof classifyRequirementsComplexity = classifyRequirementsComplexity,
): Promise<RequirementsRouting> {
  const routerInput = requirementsRouterInput(readSpecArtifact(specDirectory, requirementsFileName), firstTier);
  const routerStartTime = Date.now();
  const routeStageEntry = (costUsd: number, durationMs: number, resultText: string): StageRunResult => ({
    stageName: requirementsRoutingStepName,
    modelIdentifier: routerModelIdentifier,
    interactive: false,
    costUsd,
    durationMs,
    numTurns: 1,
    resultText,
  });
  let classification: Awaited<ReturnType<typeof classifyRequirementsComplexity>>;
  try {
    classification = await classifyRequirements(routerInput, workingDirectory);
  } catch (routerError) {
    rethrowRunInterruption(routerError, requirementsRoutingStepName);
    if (routerError instanceof UsageLimitReachedError) throw routerError;
    await letPendingSignalArrive();
    stageResults.push(routeStageEntry(0, Date.now() - routerStartTime, ""));
    const errorMessage = routerError instanceof Error ? routerError.message : String(routerError);
    return { routing: "failed", haltReason: `second routing pass failed (${errorMessage.split("\n")[0]})` };
  }
  const secondTier = classification.complexityTier;
  stageResults.push(routeStageEntry(classification.costUsd, classification.durationMs, secondTier ?? ""));
  if (secondTier === null) {
    return { routing: "failed", haltReason: "second routing pass answered without one valid COMPLEXITY line" };
  }
  const decision: RoutingDecision = {
    complexityTier: secondTier,
    source: "routed",
    givenContextLevel: routerInput.givenContextLevel,
    ratedFileName: routerInput.ratedFileName,
    selfReport: classification.selfReport ?? { judgedContextLevel: null, contextSufficiency: null, contextWhy: null },
  };
  const held = Math.abs(complexityTierRungDistance(firstTier, secondTier)) >= 2;
  writeSpecFile(
    specDirectory,
    complexityFileName,
    twoRatingRecordText(decision, readSpecArtifact(specDirectory, complexityFileName), held ? firstTier : undefined),
  );
  console.log(
    `route (second pass, requirements.md): ${secondTier} (router $${classification.costUsd.toFixed(4)}, ` +
      `${(classification.durationMs / 1000).toFixed(0)}s; context level 3 given, ` +
      `${decision.selfReport?.judgedContextLevel ?? "unreported"} judged; first ${firstTier}` +
      `${held ? " — held: two rungs" : ""})`,
  );
  return { routing: held ? "held" : "applied", decision };
}
