import { basename } from "node:path";
import { isOneOf } from "../platform/narrowing.js";
import { formatStageBanner, type StagePosition } from "../platform/terminal.js";
import {
  type ComplexityTier,
  classifyRequirementsComplexity,
  modelForStageAtTier,
  parseComplexityTier,
  requirementsRoutingStepName,
  resolveRetryStep,
} from "../routing/router.js";
import type { RoutingDecision } from "../routing/routerInput.js";
import { resolveRequirementsTier } from "../routing/tierResolution.js";
import { complexityFileName, validationFileName } from "../specification/specFileNames.js";
import { readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";
import type { StageRunResult } from "../stage/stageSession.js";
import type { RunCollaborators } from "../tracker/tracker.js";
import { runAgentNode, type StageLocation, stageRunsInteractively } from "./agentNode.js";
import { recordedBaseCommitSha } from "./baseCommit.js";
import { type LoopBackDecision, loopBackAllowance, loopBackDecision, recordLoopBackTraversal } from "./edgeRecord.js";
import {
  type HaltSitePartsByKind,
  type HaltSiteShared,
  haltAtGate,
  haltAtLoopBackCap,
  haltForEscalationApproval,
  haltForImplementRetry,
  haltOnRequirementsRouting,
  haltOnStageOutput,
  haltOnUnreadableRecord,
  issueResumeFlagsOf,
  persistentResumeFlagsOf,
  type TransitionHaltDataOf,
  type WebResearchRoundSkip,
} from "./halt.js";
import { type LoopBackEdge, loopBackEdgeNamed, type PipelineNodeName, pipelineNodeNames, stageDefinitionOfNode } from "./nodes.js";
import { publishAfterMergeRequest, publishOrDeferTicketNote } from "./publishStep.js";
import { implementResumeFlagsAfterPreemptedReviewEdge } from "./reviewGate.js";
import type { RunStepTracker } from "./runStart.js";
import { stageSessionPrompt } from "./stagePrompt.js";
import { announceTrivialTierSkip } from "./tierSkip.js";
import {
  type DeferredLoopBackRow,
  type GuardMatchKind,
  guardMatchKinds,
  guardMatchKindsRowReads,
  isGuardMatchOfKind,
  isLoopBackRow,
  type LoopBackTransitionRow,
  listedNodesInPipelineOrder,
  listedRunHonorsRetryContext,
  type RoutingTransitionRow,
  rowHaltKinds,
  stageOutputHaltData,
  type TransitionGuardContext,
  type TransitionGuardMatch,
  type TransitionGuardMatchOf,
  type TransitionPhase,
  type TransitionRow,
  type TransitionRunMode,
  transitionGuards,
  transitionHaltKinds,
  transitionNodes,
  transitionOutcomeKinds,
  transitionPhases,
  transitionRunModes,
  triggerMatchKinds,
  type UncheckedTransitionRow,
} from "./transitionTable.js";
import { normalizedFailureReport, runValidationNode, worktreeFingerprint } from "./validation.js";

// Where the run is and what it works on: every walk has all of it.
interface RunLocation {
  specDirectory: string;
  executionDirectory: string;
  repositoryPath: string;
  taskDescription: string;
  startNode: PipelineNodeName;
  maximumLoopBacksPerRun: number;
}

// The invocation's flags and seams, each with a default when absent.
interface RunSettings {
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
}

// What the interpreter updates in place and runPipeline reads back for the run-log line and
// the route summary. The optional ones start empty when the caller keeps no record of its own.
interface RunLedger {
  complexityTier: ComplexityTier;
  stageResults: StageRunResult[];
  runStepTracker: RunStepTracker;
  requirementsRoutingDecision?: RoutingDecision;
  escalationEvents?: string[];
  // Where a usage-limit halt resumes: the node whose session hit the limit, with the flags
  // that reproduce its exact attempt (model, retry context).
  usageLimitResume?: { resumeNode: PipelineNodeName; resumeFlags: string };
}

export interface RunContext extends RunLocation, RunSettings, RunLedger {}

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
  return Object.entries(value).flatMap(([fieldName, fieldValue]) =>
    fieldName === "haltKind" ? [fieldValue] : haltKindFieldsOf(fieldValue),
  );
}

// AC8: a table the interpreter cannot resolve is refused before any node runs.
function assertResolvableTable(transitionTable: readonly UncheckedTransitionRow[]): asserts transitionTable is readonly TransitionRow[] {
  transitionTable.forEach((row, rowIndex) => {
    const refuse = (problem: string): never => {
      throw new Error(`transition table row ${rowIndex} (${JSON.stringify(row)}): ${problem}`);
    };
    if (!Object.hasOwn(transitionNodes, row.fromNode)) refuse(`unknown node ${row.fromNode}`);
    if (!transitionPhases.includes(row.phase)) refuse(`unknown phase ${row.phase}`);
    if (
      !Array.isArray(row.runModes) ||
      row.runModes.length === 0 ||
      !row.runModes.every((runMode) => transitionRunModes.includes(runMode))
    ) {
      refuse("runModes must name full, stages or both");
    }
    if (!Object.hasOwn(transitionGuards, row.guard)) refuse(`unknown guard ${row.guard}`);
    if (!transitionOutcomeKinds.includes(row.outcome?.kind)) refuse(`unknown outcome ${row.outcome?.kind}`);
    if (row.outcome.kind === "advance" && row.outcome.toNode !== undefined && !Object.hasOwn(transitionNodes, row.outcome.toNode)) {
      refuse(`advance to unknown node ${row.outcome.toNode}`);
    }
    if (row.outcome.kind === "loop-back") {
      if (loopBackEdgeNamed(row.outcome.edgeName) === undefined) refuse(`unknown loop-back edge ${row.outcome.edgeName}`);
      if (row.traversal === undefined || row.traversalModel === undefined)
        refuse("a loop-back row names its traversal and traversal model");
      if (row.capHalt === undefined || row.unreadableRecordHalt === undefined)
        refuse("a loop-back row names its cap and unreadable-record halts");
      if (row.traversal !== "immediate" && row.unreadableTraversalHalt === undefined)
        refuse("a round recorded after its sessions names its unreadable-traversal halt");
      if ((row.escalationHalt === undefined) !== (row.escalationRetryReason === undefined))
        refuse("escalation needs both its halt and its retry reason");
    }
    if (row.phase === "routing" && row.routingHalt === undefined) refuse("a routing row names its halt");
    if (row.outcome.kind === "halt" && !isOneOf(rowHaltKinds, row.outcome.haltKind)) {
      refuse(
        `a row's own outcome halts with one of ${rowHaltKinds.join(", ")}: ${row.outcome.haltKind} is read at the site that has its parts`,
      );
    }
    const slotHaltKinds = [
      ["routingHalt", "requirements-routing"],
      ["capHalt", "loop-back-cap"],
      ["unreadableRecordHalt", "unreadable-record"],
      ["unreadableTraversalHalt", "unreadable-record"],
      ["escalationHalt", "escalation-approval"],
    ] as const;
    for (const [slotName, slotHaltKind] of slotHaltKinds) {
      const slotHalt = row[slotName];
      if (slotHalt !== undefined && slotHalt.haltKind !== slotHaltKind)
        refuse(`${slotName} is a ${slotHaltKind} halt, not ${slotHalt.haltKind}`);
    }
    // A guard that never supplies the part a row's outcome reads would print a halt or write a
    // traverse line with a hole in it.
    const matchKindsRead = guardMatchKindsRowReads(row);
    const matchKindHanded = guardMatchKinds[row.guard];
    if (matchKindsRead !== undefined && !isOneOf(matchKindsRead, matchKindHanded)) {
      refuse(`guard ${row.guard} hands a ${matchKindHanded} match, and this row's outcome reads ${matchKindsRead.join(" or ")}`);
    }
    // Publish runs in the node's action, ahead of its marker, exit and edge rows: a row there that
    // can stop the run or send it back would decide after the push and the merge request, and its
    // resume would publish again. An edge row that advances or ends decides nothing, so it stays.
    const stopsOrLoopsBack =
      row.phase === "marker" ||
      row.phase === "exit" ||
      (row.phase === "edge" && (row.outcome.kind === "halt" || row.outcome.kind === "loop-back"));
    if (stopsOrLoopsBack && transitionNodes[row.fromNode].afterSession === "publish") {
      refuse(
        `a ${row.phase} row on ${row.fromNode} would run after its outward write (push, merge request, ticket note), never ahead of it`,
      );
    }
    for (const haltKind of haltKindFieldsOf(row)) {
      if (typeof haltKind !== "string" || !Object.hasOwn(transitionHaltKinds, haltKind)) refuse(`unknown halt kind ${String(haltKind)}`);
    }
  });
}

export async function runTransitionTable(
  transitionTable: readonly UncheckedTransitionRow[],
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
  const listedNodes = listedNodesInPipelineOrder(listedStages);

  // Per invocation, never a loop-back counter (those live in edges.md): lost with the
  // invocation, so an unfinished NEEDS-WEB round never counts.
  const routedImplementModel = (): string => modelForStageAtTier("implement", runContext.complexityTier);
  let startingImplementModelIdentifier = implementModelOverride ?? routedImplementModel();
  let implementModelIdentifier = startingImplementModelIdentifier;
  let sameModelRetrySpent = false;
  let retryContextFileName =
    !profile.listPicksNodes || listedRunHonorsRetryContext(listedStages) ? runContext.retryContextFileName : undefined;
  let requirementsRoutingAsked = false;
  let previousValidationFailure: { normalizedReport: string; worktreeState: string | undefined } | undefined;
  let validationOutcome: TransitionGuardContext["validationOutcome"];
  let pendingLoopBackNote: string | undefined;
  let pendingWebResearchTraversal: { row: DeferredLoopBackRow; triggerText: string } | undefined;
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
          ? implementResumeFlagsAfterPreemptedReviewEdge(
              issueReference,
              implementModelIdentifier,
              startingImplementModelIdentifier,
              sameModelRetrySpent,
            )
          : persistentResumeFlags,
      validationOutcome,
      requirementsRoutingAsked,
      passedNodes,
    });

  // Each halt names its kind's function, which declares the row data and the parts it reads.
  const haltSiteAt = (haltNode: PipelineNodeName): HaltSiteShared => ({
    specDirectory,
    haltNode,
    resumeFlags: {
      persistent: persistentResumeFlags,
      issue: issueResumeFlags,
      attempt: (resumeNode) => (resumeNode === usageLimitResume.resumeNode ? usageLimitResume.resumeFlags : persistentResumeFlags),
      implementInForce: (retryContextFile) =>
        `${issueResumeFlags} --retry-context ${retryContextFile} --implement-model ${implementModelIdentifier}`,
    },
    listedStagesFrom: (resumeNode) => {
      const listIndex = listedNodes.indexOf(resumeNode);
      if (listIndex < 0) throw new Error(`a --stages halt resumes at ${resumeNode}, which the list does not name`);
      return listedNodes.slice(listIndex);
    },
  });

  const haltStep = (haltOutcome: string): NodeStep => ({ outcome: haltOutcome });

  // What a halt may print or rewrite of the match; a kind without the part hands none.
  const guardReadingOf = (guardMatch: TransitionGuardMatch) => ({
    guardDetailLines: "guardDetailLines" in guardMatch ? guardMatch.guardDetailLines : undefined,
    failureReport: "failureReport" in guardMatch ? guardMatch.failureReport : undefined,
  });

  // assertResolvableTable already refused a row whose guard hands another kind than its outcome
  // reads, so a throw here is a defect in that check, never a table's.
  const matchOfKind = <Kinds extends GuardMatchKind>(
    row: TransitionRow,
    guardMatch: TransitionGuardMatch,
    matchKinds: readonly Kinds[],
  ): TransitionGuardMatchOf<Kinds> => {
    if (!isGuardMatchOfKind(guardMatch, matchKinds)) {
      throw new Error(
        `guard ${row.guard} at ${row.fromNode} hands a ${guardMatch.matchKind} match, and its row reads ${matchKinds.join(" or ")}`,
      );
    }
    return guardMatch;
  };

  // edges.md refused the traversal: at an allowance, or unreadable.
  const haltOnRefusedLoopBack = (
    row: LoopBackTransitionRow,
    refusal: Extract<LoopBackDecision, { taken: false }>,
    node: PipelineNodeName,
    guardMatch: TransitionGuardMatch,
    roundSkip?: WebResearchRoundSkip,
  ): NodeStep =>
    refusal.halt === "cap"
      ? haltStep(
          haltAtLoopBackCap({ ...haltSiteAt(node), haltData: row.capHalt, ...guardReadingOf(guardMatch), decision: refusal, roundSkip }),
        )
      : haltStep(
          haltOnUnreadableRecord({
            ...haltSiteAt(node),
            haltData: row.unreadableRecordHalt,
            ...guardReadingOf(guardMatch),
            decision: refusal,
          }),
        );

  const haltOnStageOutputAt = (node: PipelineNodeName, haltReason: string): NodeStep =>
    haltStep(haltOnStageOutput({ ...haltSiteAt(node), haltData: stageOutputHaltData, decision: { haltReason, detailLines: [] } }));

  const haltOnUnreadableTraversal = (
    row: DeferredLoopBackRow,
    node: PipelineNodeName,
    decision: Extract<LoopBackDecision, { taken: false }>,
  ): NodeStep => haltStep(haltOnUnreadableRecord({ ...haltSiteAt(node), haltData: row.unreadableTraversalHalt, decision }));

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

  const traversalModelOf = (row: LoopBackTransitionRow): string =>
    row.traversalModel === "implement-routed" ? routedImplementModel() : implementModelIdentifier;

  const runWebResearchSession = (
    webResearchEdge: LoopBackEdge,
    webQuestions: string[],
    bannerNote: string,
  ): Promise<string | undefined> => {
    const webResearchDefinition = stageDefinitionOfNode(webResearchEdge.toNode);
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
  const roundSkipOf = (emitterNode: PipelineNodeName): WebResearchRoundSkip | undefined => {
    const forwardRow = rowsAt(emitterNode, "edge").find((row) => row.outcome.kind === "advance" && row.outcome.toNode !== undefined);
    const nodeAfterEmitter = forwardRow?.outcome.kind === "advance" ? forwardRow.outcome.toNode : undefined;
    if (nodeAfterEmitter === undefined) return undefined;
    for (const exitRow of rowsAt(emitterNode, "exit")) {
      const exitMatch = evaluateGuard(exitRow);
      if (exitMatch?.matchKind === "gate") return { nodeAfterEmitter, emitterExitHalt: exitMatch.gateHalt };
    }
    return { nodeAfterEmitter };
  };

  // Escalation keeps its own ladder: monotonic within the invocation, one same-model retry,
  // and a step past the auto-escalation cap halts for the human's approval.
  const escalateImplementModel = (
    escalationHalt: TransitionHaltDataOf<"escalation-approval">,
    escalationRetryReason: string,
    edgeCount: number,
    haltNode: PipelineNodeName,
  ): NodeStep | undefined => {
    const retryReason = `${escalationRetryReason} ${edgeCount}`;
    const escalationStep = resolveRetryStep(implementModelIdentifier, startingImplementModelIdentifier, sameModelRetrySpent);
    if (escalationStep.decision === "retry-same-model") {
      sameModelRetrySpent = true;
      escalationEvents.push(`implement ${implementModelIdentifier} retried on the same model (${retryReason})`);
      return undefined;
    }
    if (escalationStep.decision === "approval-required") {
      return haltStep(
        haltForEscalationApproval({
          ...haltSiteAt(haltNode),
          haltData: escalationHalt,
          escalation: {
            currentModelIdentifier: implementModelIdentifier,
            nextModelIdentifier: escalationStep.nextModelIdentifier,
            startingModelIdentifier: startingImplementModelIdentifier,
            retryReason,
            retryContextFileName,
          },
        }),
      );
    }
    if (escalationStep.decision === "escalate") {
      escalationEvents.push(`implement ${implementModelIdentifier} → ${escalationStep.nextModelIdentifier} (${retryReason})`);
      implementModelIdentifier = escalationStep.nextModelIdentifier;
    }
    return undefined;
  };

  const takeLoopBack = async (
    row: LoopBackTransitionRow,
    guardMatch: TransitionGuardMatch,
    node: PipelineNodeName,
  ): Promise<NodeStep | undefined> => {
    const { edgeName } = row.outcome;
    const loopBackEdge = loopBackEdgeNamed(edgeName);
    if (loopBackEdge === undefined) throw new Error(`unknown loop-back edge ${edgeName}`);

    if (row.traversal === "immediate") {
      // The traverse line is written before any escalation, so an approval halt that follows
      // never loses it and its resume never repeats it.
      const decision = loopBackDecision(specDirectory, maximumLoopBacksPerRun, edgeName, {
        triggerText: matchOfKind(row, guardMatch, triggerMatchKinds).triggerText,
        implementModelIdentifier: traversalModelOf(row),
      });
      if (!decision.taken) return haltOnRefusedLoopBack(row, decision, node, guardMatch);
      if (row.retryValidationReportHeading !== undefined) {
        writeSpecFile(
          specDirectory,
          validationFileName,
          `${row.retryValidationReportHeading.replace("{edgeCount}", String(decision.edgeCount))}\n\n${matchOfKind(row, guardMatch, ["validation-failure"]).failureReport}\n`,
        );
      }
      retryContextFileName = row.retryContextFile;
      pendingLoopBackNote = decision.bannerNote;
      if (row.escalationHalt !== undefined && row.escalationRetryReason !== undefined) {
        const escalationHalt = escalateImplementModel(row.escalationHalt, row.escalationRetryReason, decision.edgeCount, node);
        if (escalationHalt) return escalationHalt;
      }
      return { nextNode: loopBackEdge.toNode };
    }

    const webQuestionsMatch = matchOfKind(row, guardMatch, ["web-questions"]);
    if (row.traversal === "after-emitter-folds-in") {
      const allowance = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, edgeName);
      if (!allowance.taken) {
        return haltOnRefusedLoopBack(row, allowance, node, guardMatch, row.capHalt.offersRoundSkip ? roundSkipOf(node) : undefined);
      }
      const webResearchOutputHalt = await runWebResearchSession(loopBackEdge, webQuestionsMatch.webQuestions, allowance.bannerNote);
      if (webResearchOutputHalt) return haltOnStageOutputAt(node, webResearchOutputHalt);
      pendingWebResearchTraversal = { row, triggerText: webQuestionsMatch.triggerText };
      retryContextFileName = row.retryContextFile;
      return { nextNode: node };
    }

    if (row.traversal === "after-inline-retry") {
      const emitterDefinition = stageDefinitionOfNode(node);
      if (!emitterDefinition.buildRetryPrompt) throw new Error(`${node} emits a web-research round but has no retry prompt`);
      // The emitter's exit gate does not look at NEEDS-WEB, so the lines are read again after
      // every round; at the edge's allowance that re-read is the cap halt.
      const nextRoundMatch = () => {
        const rereadMatch = evaluateGuard(row);
        return rereadMatch === undefined ? undefined : matchOfKind(row, rereadMatch, ["web-questions"]);
      };
      for (let roundMatch: typeof webQuestionsMatch | undefined = webQuestionsMatch; roundMatch; roundMatch = nextRoundMatch()) {
        const allowance = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, edgeName);
        if (!allowance.taken) return haltOnRefusedLoopBack(row, allowance, node, roundMatch);
        const roundOutputHalt =
          (await runWebResearchSession(loopBackEdge, roundMatch.webQuestions, allowance.bannerNote)) ??
          (await runAgentNode(
            node,
            modelForStageAtTier(emitterDefinition.stageName, runContext.complexityTier),
            emitterDefinition.buildRetryPrompt(specDirectory, row.retryContextFile ?? ""),
            stageLocation,
            stageResults,
          ));
        if (roundOutputHalt) return haltOnStageOutputAt(node, roundOutputHalt);
        const recordedRound = recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, edgeName, {
          triggerText: roundMatch.triggerText,
          implementModelIdentifier: traversalModelOf(row),
        });
        if (!recordedRound.taken) return haltOnUnreadableTraversal(row, node, recordedRound);
      }
      return undefined;
    }
    throw new Error(`loop-back row at ${node} names an unknown traversal ${String(row.traversal)}`);
  };

  // undefined: the node goes on to its next row or phase.
  const applyOutcome = async (
    row: TransitionRow,
    guardMatch: TransitionGuardMatch,
    node: PipelineNodeName,
  ): Promise<NodeStep | undefined> => {
    if (isLoopBackRow(row)) return takeLoopBack(row, guardMatch, node);
    const { outcome } = row;
    if (outcome.kind === "advance") return outcome.toNode === undefined ? undefined : advanceTo(outcome.toNode);
    if (outcome.kind === "end") return { outcome: profile.completedOutcome };
    if (outcome.kind === "halt") {
      if (outcome.haltKind !== "gate")
        return haltStep(haltForImplementRetry({ ...haltSiteAt(node), haltData: outcome, ...guardReadingOf(guardMatch) }));
      const gateMatch = matchOfKind(row, guardMatch, ["gate", "printed-halt"]);
      const gateSite = { ...haltSiteAt(node), haltData: outcome };
      return haltStep(
        gateMatch.matchKind === "gate"
          ? haltAtGate({ ...gateSite, decision: gateMatch.gateHalt })
          : haltAtGate({ ...gateSite, printedHaltOutcome: gateMatch.printedHaltOutcome }),
      );
    }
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

  // A resume command carries the pending retry context only for the node that reads a failure
  // report: a NEEDS-WEB fold-in also sets one (web-research.md, for plan or research), and the
  // CLI refuses the flag anywhere but on implement.
  const failureReportRetryFlag = (node: PipelineNodeName): string =>
    retryContextFileName !== undefined && transitionNodes[node].retriesOnFailureReport === true
      ? ` --retry-context ${retryContextFileName}`
      : "";

  // specs/0032: once per invocation the second rating may replace the tier in force; it moves
  // at most one rung on its own, and a halt resumes at the node it ran ahead of.
  const runRequirementsRouting = async (
    row: RoutingTransitionRow,
    guardMatch: TransitionGuardMatch,
    node: PipelineNodeName,
  ): Promise<NodeStep | undefined> => {
    requirementsRoutingAsked = true;
    usageLimitResume.resumeNode = node;
    usageLimitResume.resumeFlags = persistentResumeFlags + failureReportRetryFlag(node);
    const { routingState } = matchOfKind(row, guardMatch, ["routing"]);
    if (routingState === "hand-edited") {
      // The tier in force was read before plan ran, so an edit made during plan is applied here.
      runContext.complexityTier = parseComplexityTier(readSpecArtifact(specDirectory, complexityFileName));
      console.log(`route: ${runContext.complexityTier} binds — complexity.md was edited by hand, so no second rating is asked`);
    }
    if (routingState === "due") {
      const firstTier = runContext.complexityTier;
      runStepTracker.currentStep = requirementsRoutingStepName;
      const haltOnRouting = (routing: HaltSitePartsByKind["requirements-routing"]["requirementsRouting"]["routing"]): NodeStep =>
        haltStep(
          haltOnRequirementsRouting({ ...haltSiteAt(node), haltData: row.routingHalt, requirementsRouting: { routing, firstTier } }),
        );
      const requirementsRouting = await resolveRequirementsTier(
        specDirectory,
        executionDirectory,
        firstTier,
        stageResults,
        classifyRequirements,
      );
      if (requirementsRouting.routing === "failed") return haltOnRouting(requirementsRouting);
      runContext.requirementsRoutingDecision = requirementsRouting.decision;
      if (requirementsRouting.routing === "held") return haltOnRouting(requirementsRouting);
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
    const stageDefinition = stageDefinitionOfNode(node);
    const runInteractively = retryContextFileName === undefined && stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stagePrompt = stageSessionPrompt(
      stageDefinition,
      specDirectory,
      taskDescription,
      executionDirectory,
      runInteractively,
      retryContextFileName,
    );
    const onImplementLadder = profile.implementLadder && nodeRecord.model === "implement-ladder";
    usageLimitResume.resumeNode = node;
    usageLimitResume.resumeFlags = onImplementLadder
      ? `${issueResumeFlags}${failureReportRetryFlag(node)} --implement-model ${implementModelIdentifier}`
      : persistentResumeFlags + failureReportRetryFlag(node);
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
    if (stageOutputHalt) return haltOnStageOutputAt(node, stageOutputHalt);
    // The emitter just folded web-research's answers in: the round finished, so it counts now.
    if (pendingWebResearchTraversal) {
      const { row, triggerText } = pendingWebResearchTraversal;
      pendingWebResearchTraversal = undefined;
      const recordedRound = recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, row.outcome.edgeName, {
        triggerText,
        implementModelIdentifier: traversalModelOf(row),
      });
      if (!recordedRound.taken) return haltOnUnreadableTraversal(row, node, recordedRound);
    }
    if (nodeRecord.afterSession === "publish") {
      publishAfterMergeRequest(specDirectory, executionDirectory, publishArchivePath, collaborators.forge);
      if (profile.postsTicketNote && issueReference) {
        publishOrDeferTicketNote(
          issueReference,
          publishTicketOverride,
          executionDirectory,
          specDirectory,
          specDirectoryName,
          collaborators,
        );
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
