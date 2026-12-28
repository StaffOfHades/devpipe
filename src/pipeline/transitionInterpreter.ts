import { basename } from "node:path";
import { pipelineStages, stageDefinitionByName } from "../stage/stages.js";
import type { StageRunResult } from "../stage/stageSession.js";
import { formatStageBanner, type StagePosition } from "../platform/terminal.js";
import {
  classifyRequirementsComplexity,
  modelForStageAtTier,
  parseComplexityTier,
  requirementsRoutingStepName,
  resolveRetryStep,
  type ComplexityTier,
} from "../routing/router.js";
import type { RoutingDecision } from "../routing/routerInput.js";
import { resolveRequirementsTier } from "../routing/tierResolution.js";
import { readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";
import { complexityFileName, validationFileName } from "../specification/specFileNames.js";
import type { RunCollaborators } from "../tracker/tracker.js";
import { type LoopBackEdge, type PipelineNodeName, loopBackEdgeNamed, pipelineNodeNames } from "./nodes.js";
import { loopBackAllowance, loopBackDecision, recordLoopBackTraversal } from "./edgeRecord.js";
import { recordedBaseCommitSha } from "./baseCommit.js";
import { stageSessionPrompt } from "./stagePrompt.js";
import { normalizedFailureReport, runValidationNode, worktreeFingerprint } from "./validation.js";
import { announceTrivialTierSkip } from "./tierSkip.js";
import { runAgentNode, stageRunsInteractively, type StageLocation } from "./agentNode.js";
import { publishAfterMergeRequest, publishOrDeferTicketNote } from "./publishStep.js";
import { implementResumeFlagsAfterPreemptedReviewEdge } from "./reviewGate.js";
import { issueResumeFlagsOf, persistentResumeFlagsOf, type TransitionHaltData, type TransitionHaltSite } from "./halt.js";
import type { RunStepTracker } from "./runStart.js";
import {
  stageOutputHaltData,
  transitionGuards,
  transitionHaltKinds,
  transitionNodes,
  transitionOutcomeKinds,
  transitionPhases,
  transitionRunModes,
  type TransitionGuardContext,
  type TransitionGuardMatch,
  type TransitionPhase,
  type TransitionRow,
  type TransitionRunMode,
} from "./transitionTable.js";

// What runPipeline hands the interpreter, and reads back for the run-log line and the route
// summary: complexityTier, requirementsRoutingDecision, escalationEvents, usageLimitResume and
// stageResults are updated in place.
export interface RunContext {
  specDirectory: string;
  executionDirectory: string;
  repositoryPath: string;
  taskDescription: string;
  startNode: PipelineNodeName;
  complexityTier: ComplexityTier;
  stageResults: StageRunResult[];
  runStepTracker: RunStepTracker;
  maximumLoopBacksPerRun: number;
  listedStages?: string[];
  interactiveEnabled?: boolean;
  issueReference?: string;
  publishTicketOverride?: boolean;
  implementModelOverride?: string;
  retryContextFileName?: string;
  collaborators?: RunCollaborators;
  publishArchivePath?: string;
  specDirectoryName?: string;
  pinnedComplexityTier?: ComplexityTier;
  classifyRequirements?: typeof classifyRequirementsComplexity;
  requirementsRoutingDecision?: RoutingDecision;
  escalationEvents?: string[];
  // Where a usage-limit halt resumes: the node whose session hit the limit, with the flags
  // that reproduce its exact attempt (model, retry context).
  usageLimitResume?: { resumeNode: PipelineNodeName; resumeFlags: string };
}

// How a run mode reads the same rows. A full run walks the table from its start node with
// implement on the escalation ladder; a --stages run walks the listed stages in pipeline
// order — a list picks stages, never gates, so a code gate an advance row leads to still runs.
interface RunModeProfile {
  listPicksNodes: boolean;
  implementLadder: boolean;
  postsTicketNote: boolean;
  completedOutcome: string;
}

const runModeProfiles: Record<TransitionRunMode, RunModeProfile> = {
  full: { listPicksNodes: false, implementLadder: true, postsTicketNote: true, completedOutcome: "completed" },
  stages: { listPicksNodes: true, implementLadder: false, postsTicketNote: false, completedOutcome: "completed (manual stages)" },
};

type NodeStep = { nextNode: PipelineNodeName } | { outcome: string };

function haltKindFieldsOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(haltKindFieldsOf);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([fieldName, fieldValue]) => (fieldName === "haltKind" ? [fieldValue] : haltKindFieldsOf(fieldValue)));
}

// AC8: a table the interpreter cannot resolve is refused before any node runs.
function assertResolvableTable(transitionTable: readonly TransitionRow[]): void {
  transitionTable.forEach((row, rowIndex) => {
    const refuse = (problem: string): never => {
      throw new Error(`transition table row ${rowIndex} (${JSON.stringify(row)}): ${problem}`);
    };
    if (!Object.hasOwn(transitionNodes, row.fromNode)) refuse(`unknown node ${row.fromNode}`);
    if (!transitionPhases.includes(row.phase)) refuse(`unknown phase ${row.phase}`);
    if (!Array.isArray(row.runModes) || row.runModes.length === 0 || !row.runModes.every((runMode) => transitionRunModes.includes(runMode))) {
      refuse("runModes must name full, stages or both");
    }
    if (!Object.hasOwn(transitionGuards, row.guard)) refuse(`unknown guard ${row.guard}`);
    if (!transitionOutcomeKinds.includes(row.outcome?.kind)) refuse(`unknown outcome ${row.outcome?.kind}`);
    if (row.outcome.kind === "advance" && row.outcome.toNode !== undefined && !Object.hasOwn(transitionNodes, row.outcome.toNode)) {
      refuse(`advance to unknown node ${row.outcome.toNode}`);
    }
    if (row.outcome.kind === "loop-back") {
      if (loopBackEdgeNamed(row.outcome.edgeName) === undefined) refuse(`unknown loop-back edge ${row.outcome.edgeName}`);
      if (row.traversal === undefined || row.traversalModel === undefined) refuse("a loop-back row names its traversal and traversal model");
      if (row.capHalt === undefined || row.unreadableRecordHalt === undefined) refuse("a loop-back row names its cap and unreadable-record halts");
      if (row.traversal !== "immediate" && row.unreadableTraversalHalt === undefined) refuse("a round recorded after its sessions names its unreadable-traversal halt");
      if ((row.escalationHalt === undefined) !== (row.escalationRetryReason === undefined)) refuse("escalation needs both its halt and its retry reason");
    }
    if (row.phase === "routing" && row.routingHalt === undefined) refuse("a routing row names its halt");
    // Publish runs in the node's action, ahead of its marker, exit and edge rows: a row there that
    // can stop the run or send it back would decide after the push and the merge request, and its
    // resume would publish again. An edge row that advances or ends decides nothing, so it stays.
    const stopsOrLoopsBack =
      row.phase === "marker" || row.phase === "exit" || (row.phase === "edge" && (row.outcome.kind === "halt" || row.outcome.kind === "loop-back"));
    if (stopsOrLoopsBack && transitionNodes[row.fromNode].afterSession === "publish") {
      refuse(`a ${row.phase} row on ${row.fromNode} would run after its outward write (push, merge request, ticket note), never ahead of it`);
    }
    for (const haltKind of haltKindFieldsOf(row)) {
      if (typeof haltKind !== "string" || !Object.hasOwn(transitionHaltKinds, haltKind)) refuse(`unknown halt kind ${String(haltKind)}`);
    }
  });
}

export async function runTransitionTable(
  transitionTable: readonly TransitionRow[],
  runMode: TransitionRunMode,
  runContext: RunContext,
): Promise<string> {
  assertResolvableTable(transitionTable);
  const profile = runModeProfiles[runMode];
  const {
    specDirectory,
    executionDirectory,
    repositoryPath,
    taskDescription,
    stageResults,
    runStepTracker,
    maximumLoopBacksPerRun,
    interactiveEnabled = true,
    issueReference,
    publishTicketOverride,
    implementModelOverride,
    collaborators = {},
    publishArchivePath,
    specDirectoryName = basename(specDirectory),
    pinnedComplexityTier,
    classifyRequirements = classifyRequirementsComplexity,
  } = runContext;
  const issueResumeFlags = issueResumeFlagsOf(issueReference);
  const persistentResumeFlags = persistentResumeFlagsOf(issueReference, implementModelOverride);
  const escalationEvents = (runContext.escalationEvents ??= []);
  const usageLimitResume = (runContext.usageLimitResume ??= { resumeNode: runContext.startNode, resumeFlags: persistentResumeFlags });
  const stageLocation: StageLocation = { specDirectory, workingDirectory: executionDirectory, repositoryPath };
  const listedStages = runContext.listedStages ?? [];
  const listedNodes: PipelineNodeName[] = pipelineStages
    .map((stageDefinition): string => stageDefinition.stageName)
    .filter((stageName): stageName is PipelineNodeName => Object.hasOwn(transitionNodes, stageName) && listedStages.includes(stageName));

  // Per invocation, never a loop-back counter (those live in edges.md): lost with the
  // invocation, so an unfinished NEEDS-WEB round never counts.
  const routedImplementModel = (): string => modelForStageAtTier("implement", runContext.complexityTier);
  let startingImplementModelIdentifier = implementModelOverride ?? routedImplementModel();
  let implementModelIdentifier = startingImplementModelIdentifier;
  let sameModelRetrySpent = false;
  // The first session of the invocation takes it, and the CLI checks only that --from names
  // implement — which a --stages run never reads. So a list honors it only when it starts on
  // the node whose retry reads a failure report; any other first stage would get its own retry
  // prompt (plan's NEEDS-WEB fold-in over review.md) and lose its interactive session.
  const firstListedNode = listedNodes[0];
  const listStartsOnFailureReportRetry = firstListedNode !== undefined && transitionNodes[firstListedNode].retriesOnFailureReport === true;
  let retryContextFileName = !profile.listPicksNodes || listStartsOnFailureReportRetry ? runContext.retryContextFileName : undefined;
  let requirementsRoutingAsked = false;
  let previousValidationFailure: { normalizedReport: string; worktreeState: string | undefined } | undefined;
  let validationOutcome: TransitionGuardContext["validationOutcome"];
  let pendingLoopBackNote: string | undefined;
  let pendingWebResearchTraversal: { row: TransitionRow; triggerText: string } | undefined;
  let listCursor = -1;
  const passedNodes = new Set<PipelineNodeName>();

  if (profile.implementLadder && implementModelOverride) console.log(`route: implement model override — ${implementModelOverride}`);

  const rowsAt = (node: PipelineNodeName, phase: TransitionPhase): TransitionRow[] =>
    transitionTable.filter(
      (row) =>
        row.fromNode === node &&
        row.phase === phase &&
        row.runModes.includes(runMode) &&
        (row.unlessListed === undefined || !listedStages.includes(row.unlessListed)),
    );

  const evaluateGuard = (row: TransitionRow): TransitionGuardMatch | undefined =>
    transitionGuards[row.guard]({
      row,
      specDirectory,
      executionDirectory,
      complexityTier: runContext.complexityTier,
      pinnedComplexityTier,
      persistentResumeFlags,
      reviewGateImplementResumeFlags: () =>
        profile.implementLadder
          ? implementResumeFlagsAfterPreemptedReviewEdge(issueReference, implementModelIdentifier, startingImplementModelIdentifier, sameModelRetrySpent)
          : persistentResumeFlags,
      validationOutcome,
      requirementsRoutingAsked,
      passedNodes,
    });

  const halt = (haltData: TransitionHaltData | undefined, haltNode: PipelineNodeName, siteParts: Partial<TransitionHaltSite> = {}): NodeStep => {
    if (haltData === undefined) throw new Error(`a row at ${haltNode} halted without naming its halt kind`);
    const haltKind = transitionHaltKinds[haltData.haltKind];
    if (haltKind === undefined) throw new Error(`unknown halt kind ${haltData.haltKind} at ${haltNode}`);
    return {
      outcome: haltKind({
        specDirectory,
        haltNode,
        haltData,
        resumeFlags: {
          persistent: persistentResumeFlags,
          issue: issueResumeFlags,
          attempt: (resumeNode) => (resumeNode === usageLimitResume.resumeNode ? usageLimitResume.resumeFlags : persistentResumeFlags),
          implementInForce: (retryContextFile) => `${issueResumeFlags} --retry-context ${retryContextFile} --implement-model ${implementModelIdentifier}`,
        },
        listedStagesFrom: (resumeNode) => {
          const listIndex = listedNodes.indexOf(resumeNode);
          if (listIndex < 0) throw new Error(`a --stages halt resumes at ${resumeNode}, which the list does not name`);
          return listedNodes.slice(listIndex);
        },
        ...siteParts,
      }),
    };
  };

  const haltSitePartsOf = (guardMatch: TransitionGuardMatch): Partial<TransitionHaltSite> => ({
    decision: guardMatch.gateHalt,
    printedHaltOutcome: guardMatch.printedHaltOutcome,
    guardDetailLines: guardMatch.guardDetailLines,
    failureReport: guardMatch.failureReport,
  });

  // A --stages run follows an advance into a code gate; any other target means the next listed
  // stage, and past the list's end the run is complete.
  const advanceTo = (toNode: PipelineNodeName): NodeStep => {
    if (!profile.listPicksNodes || transitionNodes[toNode].action !== "agent-session") return { nextNode: toNode };
    const nextListedNode = listedNodes[listCursor + 1];
    return nextListedNode === undefined ? { outcome: profile.completedOutcome } : { nextNode: nextListedNode };
  };

  const bannerPosition = (node: PipelineNodeName): StagePosition | undefined => {
    const nodeOrder: readonly PipelineNodeName[] = profile.listPicksNodes ? listedNodes : pipelineNodeNames;
    const currentIndex = nodeOrder.indexOf(node);
    return currentIndex < 0 ? undefined : { currentIndex, totalNodes: nodeOrder.length };
  };

  const traversalModelOf = (row: TransitionRow): string =>
    row.traversalModel === "implement-routed" ? routedImplementModel() : implementModelIdentifier;

  const runWebResearchSession = (webResearchEdge: LoopBackEdge, webQuestions: string[], bannerNote: string): Promise<string | undefined> => {
    const webResearchDefinition = stageDefinitionByName(webResearchEdge.toNode);
    runStepTracker.currentStep = webResearchEdge.toNode;
    return runAgentNode(
      webResearchEdge.toNode,
      modelForStageAtTier(webResearchDefinition.stageName, runContext.complexityTier),
      webResearchDefinition.buildPrompt(specDirectory, webQuestions.join("\n")),
      stageLocation,
      stageResults,
      false,
      undefined,
      bannerNote,
    );
  };

  // The NEEDS-WEB cap halt offers a way past the round only when the emitter's exit rows would
  // let it through, and names the node its forward row leads to.
  const roundSkipOf = (emitterNode: PipelineNodeName): TransitionHaltSite["roundSkip"] => {
    const forwardRow = rowsAt(emitterNode, "edge").find((row) => row.outcome.kind === "advance" && row.outcome.toNode !== undefined);
    const nodeAfterEmitter = forwardRow?.outcome.kind === "advance" ? forwardRow.outcome.toNode : undefined;
    if (nodeAfterEmitter === undefined) return undefined;
    for (const exitRow of rowsAt(emitterNode, "exit")) {
      const emitterExitHalt = evaluateGuard(exitRow)?.gateHalt;
      if (emitterExitHalt) return { nodeAfterEmitter, emitterExitHalt };
    }
    return { nodeAfterEmitter };
  };

  // Escalation keeps its own ladder: monotonic within the invocation, one same-model retry,
  // and a step past the auto-escalation cap halts for the human's approval.
  const escalateImplementModel = (row: TransitionRow, edgeCount: number, haltNode: PipelineNodeName): NodeStep | undefined => {
    const retryReason = `${row.escalationRetryReason} ${edgeCount}`;
    const escalationStep = resolveRetryStep(implementModelIdentifier, startingImplementModelIdentifier, sameModelRetrySpent);
    if (escalationStep.decision === "retry-same-model") {
      sameModelRetrySpent = true;
      escalationEvents.push(`implement ${implementModelIdentifier} retried on the same model (${retryReason})`);
      return undefined;
    }
    if (escalationStep.decision === "approval-required") {
      return halt(row.escalationHalt, haltNode, {
        escalation: {
          currentModelIdentifier: implementModelIdentifier,
          nextModelIdentifier: escalationStep.nextModelIdentifier,
          startingModelIdentifier: startingImplementModelIdentifier,
          retryReason,
          retryContextFileName,
        },
      });
    }
    if (escalationStep.decision === "escalate") {
      escalationEvents.push(`implement ${implementModelIdentifier} → ${escalationStep.nextModelIdentifier} (${retryReason})`);
      implementModelIdentifier = escalationStep.nextModelIdentifier;
    }
    return undefined;
  };

  const takeLoopBack = async (row: TransitionRow, guardMatch: TransitionGuardMatch, node: PipelineNodeName): Promise<NodeStep | undefined> => {
    if (row.outcome.kind !== "loop-back") throw new Error(`row at ${node} is not a loop-back`);
    const { edgeName } = row.outcome;
    const loopBackEdge = loopBackEdgeNamed(edgeName);
    if (loopBackEdge === undefined) throw new Error(`unknown loop-back edge ${edgeName}`);
    const haltSiteParts = haltSitePartsOf(guardMatch);

    if (row.traversal === "immediate") {
      // The traverse line is written before any escalation, so an approval halt that follows
      // never loses it and its resume never repeats it.
      const decision = loopBackDecision(specDirectory, maximumLoopBacksPerRun, edgeName, {
        triggerText: guardMatch.triggerText ?? "",
        implementModelIdentifier: traversalModelOf(row),
      });
      if (!decision.taken) {
        return halt(decision.halt === "cap" ? row.capHalt : row.unreadableRecordHalt, node, { ...haltSiteParts, decision });
      }
      if (row.retryValidationReportHeading !== undefined) {
        writeSpecFile(
          specDirectory,
          validationFileName,
          `${row.retryValidationReportHeading.replace("{edgeCount}", String(decision.edgeCount))}\n\n${guardMatch.failureReport ?? ""}\n`,
        );
      }
      retryContextFileName = row.retryContextFile;
      pendingLoopBackNote = decision.bannerNote;
      if (row.escalationHalt !== undefined) {
        const escalationHalt = escalateImplementModel(row, decision.edgeCount, node);
        if (escalationHalt) return escalationHalt;
      }
      return { nextNode: loopBackEdge.toNode };
    }

    const webQuestions = guardMatch.webQuestions ?? [];
    if (row.traversal === "after-emitter-folds-in") {
      const allowance = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, edgeName);
      if (!allowance.taken) {
        const capReached = allowance.halt === "cap";
        return halt(capReached ? row.capHalt : row.unreadableRecordHalt, node, {
          ...haltSiteParts,
          decision: allowance,
          roundSkip: capReached && row.capHalt?.offersRoundSkip ? roundSkipOf(node) : undefined,
        });
      }
      const webResearchOutputHalt = await runWebResearchSession(loopBackEdge, webQuestions, allowance.bannerNote);
      if (webResearchOutputHalt) return halt(stageOutputHaltData, node, { decision: { haltReason: webResearchOutputHalt, detailLines: [] } });
      pendingWebResearchTraversal = { row, triggerText: guardMatch.triggerText ?? "" };
      retryContextFileName = row.retryContextFile;
      return { nextNode: node };
    }

    if (row.traversal === "after-inline-retry") {
      const emitterDefinition = stageDefinitionByName(node);
      if (!emitterDefinition.buildRetryPrompt) throw new Error(`${node} emits a web-research round but has no retry prompt`);
      // The emitter's exit gate does not look at NEEDS-WEB, so the lines are read again after
      // every round; at the edge's allowance that re-read is the cap halt.
      for (let roundMatch: TransitionGuardMatch | undefined = guardMatch; roundMatch; roundMatch = evaluateGuard(row)) {
        const allowance = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, edgeName);
        if (!allowance.taken) {
          return halt(allowance.halt === "cap" ? row.capHalt : row.unreadableRecordHalt, node, { ...haltSitePartsOf(roundMatch), decision: allowance });
        }
        const roundOutputHalt =
          (await runWebResearchSession(loopBackEdge, roundMatch.webQuestions ?? [], allowance.bannerNote)) ??
          (await runAgentNode(
            node,
            modelForStageAtTier(emitterDefinition.stageName, runContext.complexityTier),
            emitterDefinition.buildRetryPrompt(specDirectory, row.retryContextFile ?? ""),
            stageLocation,
            stageResults,
          ));
        if (roundOutputHalt) return halt(stageOutputHaltData, node, { decision: { haltReason: roundOutputHalt, detailLines: [] } });
        const recordedRound = recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, edgeName, {
          triggerText: roundMatch.triggerText ?? "",
          implementModelIdentifier: traversalModelOf(row),
        });
        if (!recordedRound.taken) return halt(row.unreadableTraversalHalt, node, { decision: recordedRound });
      }
      return undefined;
    }
    throw new Error(`loop-back row at ${node} names an unknown traversal ${String(row.traversal)}`);
  };

  // undefined: the node goes on to its next row or phase.
  const applyOutcome = async (row: TransitionRow, guardMatch: TransitionGuardMatch, node: PipelineNodeName): Promise<NodeStep | undefined> => {
    const { outcome } = row;
    if (outcome.kind === "advance") return outcome.toNode === undefined ? undefined : advanceTo(outcome.toNode);
    if (outcome.kind === "end") return { outcome: profile.completedOutcome };
    if (outcome.kind === "halt") return halt(outcome, node, haltSitePartsOf(guardMatch));
    if (outcome.kind === "loop-back") return takeLoopBack(row, guardMatch, node);
    throw new Error(`row at ${node} has an unknown outcome ${JSON.stringify(outcome)}`);
  };

  const applyMatchingRows = async (node: PipelineNodeName, phase: TransitionPhase): Promise<NodeStep | undefined> => {
    for (const row of rowsAt(node, phase)) {
      const guardMatch = evaluateGuard(row);
      if (guardMatch === undefined) continue;
      const nodeStep = await applyOutcome(row, guardMatch, node);
      if (nodeStep) return nodeStep;
    }
    return undefined;
  };

  // Gates never fail open: a node whose edge rows all decline has nowhere to go and the run
  // stops with an error rather than advance on a guess.
  const leaveByEdgeRows = async (node: PipelineNodeName): Promise<NodeStep> => {
    const nodeStep = await applyMatchingRows(node, "edge");
    if (nodeStep === undefined) throw new Error(`no ${runMode} edge row resolves for ${node}`);
    return nodeStep;
  };

  // specs/0032: once per invocation the second rating may replace the tier in force; it moves
  // at most one rung on its own, and a halt resumes at the node it ran ahead of.
  const runRequirementsRouting = async (row: TransitionRow, guardMatch: TransitionGuardMatch, node: PipelineNodeName): Promise<NodeStep | undefined> => {
    requirementsRoutingAsked = true;
    usageLimitResume.resumeNode = node;
    usageLimitResume.resumeFlags = persistentResumeFlags;
    if (guardMatch.routingState === "hand-edited") {
      // The tier in force was read before plan ran, so an edit made during plan is applied here.
      runContext.complexityTier = parseComplexityTier(readSpecArtifact(specDirectory, complexityFileName));
      console.log(`route: ${runContext.complexityTier} binds — complexity.md was edited by hand, so no second rating is asked`);
    }
    if (guardMatch.routingState === "due") {
      const firstTier = runContext.complexityTier;
      runStepTracker.currentStep = requirementsRoutingStepName;
      const requirementsRouting = await resolveRequirementsTier(specDirectory, executionDirectory, firstTier, stageResults, classifyRequirements);
      if (requirementsRouting.routing === "failed") return halt(row.routingHalt, node, { requirementsRouting: { routing: requirementsRouting, firstTier } });
      runContext.requirementsRoutingDecision = requirementsRouting.decision;
      if (requirementsRouting.routing === "held") return halt(row.routingHalt, node, { requirementsRouting: { routing: requirementsRouting, firstTier } });
      runContext.complexityTier = requirementsRouting.decision.complexityTier;
    }
    // Re-derived once the second rating applies, before implement can have run or escalated.
    if (profile.implementLadder && !implementModelOverride) {
      startingImplementModelIdentifier = routedImplementModel();
      implementModelIdentifier = startingImplementModelIdentifier;
    }
    return applyOutcome(row, guardMatch, node);
  };

  // A routing row rates at the start of the first node past its fromNode that the run reaches.
  const applyRoutingRows = async (node: PipelineNodeName): Promise<NodeStep | undefined> => {
    for (const row of transitionTable) {
      if (row.phase !== "routing" || row.fromNode === node || !row.runModes.includes(runMode)) continue;
      const guardMatch = evaluateGuard(row);
      if (guardMatch === undefined) continue;
      const nodeStep = await runRequirementsRouting(row, guardMatch, node);
      if (nodeStep) return nodeStep;
    }
    return undefined;
  };

  const runValidation = (node: PipelineNodeName): void => {
    console.log(formatStageBanner(node, "code gate", "code", bannerPosition(node)));
    const outcome = runValidationNode(executionDirectory, recordedBaseCommitSha(specDirectory));
    if (outcome.passed) {
      // A pass between two failures means implement moved: the next failure starts fresh.
      previousValidationFailure = undefined;
      validationOutcome = { ...outcome, repeatsPreviousFailure: false };
      return;
    }
    // The first failure of an invocation has nothing to compare against. Both the report and
    // the worktree must be unchanged: the report is only an output tail.
    const validationFailure = {
      normalizedReport: normalizedFailureReport(outcome.failureReport),
      worktreeState: worktreeFingerprint(executionDirectory),
    };
    const repeatsPreviousFailure =
      validationFailure.normalizedReport === previousValidationFailure?.normalizedReport &&
      validationFailure.worktreeState !== undefined &&
      validationFailure.worktreeState === previousValidationFailure.worktreeState;
    previousValidationFailure = validationFailure;
    validationOutcome = { ...outcome, repeatsPreviousFailure };
  };

  const runAgentSession = async (node: PipelineNodeName): Promise<NodeStep | undefined> => {
    const nodeRecord = transitionNodes[node];
    const stageDefinition = stageDefinitionByName(node);
    const runInteractively = retryContextFileName === undefined && stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stagePrompt = stageSessionPrompt(stageDefinition, specDirectory, taskDescription, executionDirectory, runInteractively, retryContextFileName);
    const onImplementLadder = profile.implementLadder && nodeRecord.model === "implement-ladder";
    usageLimitResume.resumeNode = node;
    usageLimitResume.resumeFlags = onImplementLadder
      ? `${issueResumeFlags}${retryContextFileName ? ` --retry-context ${retryContextFileName}` : ""} --implement-model ${implementModelIdentifier}`
      : persistentResumeFlags;
    retryContextFileName = undefined;
    const loopBackNote = pendingLoopBackNote;
    pendingLoopBackNote = undefined;
    const stageOutputHalt = await runAgentNode(
      node,
      onImplementLadder ? implementModelIdentifier : modelForStageAtTier(stageDefinition.stageName, runContext.complexityTier),
      stagePrompt,
      stageLocation,
      stageResults,
      runInteractively,
      bannerPosition(node),
      loopBackNote,
    );
    if (stageOutputHalt) return halt(stageOutputHaltData, node, { decision: { haltReason: stageOutputHalt, detailLines: [] } });
    // The emitter just folded web-research's answers in: the round finished, so it counts now.
    if (pendingWebResearchTraversal) {
      const { row, triggerText } = pendingWebResearchTraversal;
      pendingWebResearchTraversal = undefined;
      if (row.outcome.kind !== "loop-back") throw new Error(`pending web-research round from a row that is not a loop-back`);
      const recordedRound = recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, row.outcome.edgeName, {
        triggerText,
        implementModelIdentifier: traversalModelOf(row),
      });
      if (!recordedRound.taken) return halt(row.unreadableTraversalHalt, node, { decision: recordedRound });
    }
    if (nodeRecord.afterSession === "publish") {
      publishAfterMergeRequest(specDirectory, executionDirectory, publishArchivePath, collaborators.forge);
      if (profile.postsTicketNote && issueReference) {
        publishOrDeferTicketNote(issueReference, publishTicketOverride, executionDirectory, specDirectory, specDirectoryName, collaborators);
      }
    }
    return undefined;
  };

  const visitNode = async (node: PipelineNodeName): Promise<NodeStep> => {
    const routingStep = await applyRoutingRows(node);
    if (routingStep) return routingStep;
    runStepTracker.currentStep = node;
    const listIndex = listedNodes.indexOf(node);
    if (listIndex >= 0) listCursor = listIndex;

    for (const skipRow of rowsAt(node, "skip")) {
      const guardMatch = evaluateGuard(skipRow);
      if (guardMatch === undefined) continue;
      announceTrivialTierSkip(node, specDirectory);
      // Staying on the node would skip it again forever: it leaves by its edge rows.
      return (await applyOutcome(skipRow, guardMatch, node)) ?? leaveByEdgeRows(node);
    }

    const entryStep = await applyMatchingRows(node, "entry");
    if (entryStep) return entryStep;
    if (transitionNodes[node].action === "validation") {
      runValidation(node);
    } else {
      const sessionStep = await runAgentSession(node);
      if (sessionStep) return sessionStep;
    }
    const markerStep = await applyMatchingRows(node, "marker");
    if (markerStep) return markerStep;
    const exitStep = await applyMatchingRows(node, "exit");
    if (exitStep) return exitStep;
    passedNodes.add(node);
    return leaveByEdgeRows(node);
  };

  let currentNode: PipelineNodeName | undefined = profile.listPicksNodes ? listedNodes[0] : runContext.startNode;
  if (currentNode === undefined) return profile.completedOutcome;
  while (true) {
    const nodeStep = await visitNode(currentNode);
    if ("outcome" in nodeStep) return nodeStep.outcome;
    currentNode = nodeStep.nextNode;
  }
}
