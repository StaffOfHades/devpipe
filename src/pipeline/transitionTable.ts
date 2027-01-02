import { isOneOf, keysOf } from "../platform/narrowing.js";
import { type ComplexityTier, complexityTiers } from "../routing/router.js";
import { requirementsRoutingState } from "../routing/tierResolution.js";
import {
  requirementsFileName,
  researchFileName,
  reviewFileName,
  validationFileName,
  webResearchFileName,
} from "../specification/specFileNames.js";
import { extractMarkerLines, reviewVerdict } from "../specification/specMarkers.js";
import { readSpecArtifact } from "../specification/specRepository.js";
import { pipelineStages } from "../stage/stages.js";
import {
  implementEntryHaltDecision,
  implementExitHaltDecision,
  type NodeHaltDecision,
  planExitHaltDecision,
  solutionGateHaltDecision,
  tddEntryHaltDecision,
  tddExitHaltDecision,
  unansweredWebQuestions,
} from "./gates.js";
import {
  haltAtGate,
  haltAtLoopBackCap,
  haltForEscalationApproval,
  haltForImplementRetry,
  haltOnRequirementsRouting,
  haltOnStageOutput,
  haltOnUnreadableRecord,
  type TransitionHaltData,
  type TransitionHaltDataOf,
  type TransitionHaltKind,
  type TransitionHaltSite,
} from "./halt.js";
import { isPipelineNodeName, type LoopBackEdgeName, nodeAfter, type PipelineNodeName, pipelineNodeNames } from "./nodes.js";
import { reviewGateBeforeVerdictEdge } from "./reviewGate.js";
import { stageSkippedAtTier } from "./tierSkip.js";
import type { ValidationOutcome } from "./validation.js";

// specs/0047: every transition of the pipeline is a row of one plain-data table, run by one
// interpreter (transitionInterpreter.ts) for full and --stages runs. A row names its guard and
// its halt kinds by key; the registries below are the only place a gate, marker guard or
// tier-skip check is called from. Per node visit the interpreter reads the phases in a fixed
// order: routing → skip → entry → (node action) → marker → exit → edge. Within entry, marker
// and exit every matching row applies in table order; within edge the first match decides.
export type TransitionPhase = "routing" | "skip" | "entry" | "marker" | "exit" | "edge";
export type TransitionRunMode = "full" | "stages";

export const transitionPhases: readonly TransitionPhase[] = ["routing", "skip", "entry", "marker", "exit", "edge"];
export const transitionRunModes: readonly TransitionRunMode[] = ["full", "stages"];

// advance without toNode: the row's check passed and the node goes on — a routing row into the
// node, a skip row straight to the node's edge rows, which a skipped node leaves by.
export type TransitionOutcome =
  | { kind: "advance"; toNode?: PipelineNodeName }
  | { kind: "loop-back"; edgeName: LoopBackEdgeName }
  | ({ kind: "halt" } & RowHaltData)
  | { kind: "end" };

// The kinds a row's own outcome may halt with: what they read is what a guard hands over.
// Every other kind sits in the row slot named for it, read at the site that has its parts.
export const rowHaltKinds = ["gate", "retry-implement"] as const;

type RowHaltData = TransitionHaltDataOf<(typeof rowHaltKinds)[number]>;

export const transitionOutcomeKinds: readonly TransitionOutcome["kind"][] = ["advance", "loop-back", "halt", "end"];

// immediate: edges.md records the traversal at once and the target node runs next;
// after-emitter-folds-in: web-research answers, the emitter re-enters through its whole node
// path with the answers as retry context, and the round is recorded once that session ended;
// after-inline-retry: web-research and the emitter's retry run in place, the round is recorded,
// and the guard is read again until no line remains.
export type LoopBackTraversal = "immediate" | "after-emitter-folds-in" | "after-inline-retry";

interface TransitionRowShared {
  fromNode: PipelineNodeName;
  guard: TransitionGuardKey;
  runModes: TransitionRunMode[];
  // Skip rows: the tier the row skips at.
  complexityTier?: ComplexityTier;
  // A --stages row that stands down when the list names this node.
  unlessListed?: PipelineNodeName;
}

type NodePhase = Exclude<TransitionPhase, "routing">;
type LoopBackOutcome = Extract<TransitionOutcome, { kind: "loop-back" }>;
type ForwardOutcome = Exclude<TransitionOutcome, LoopBackOutcome>;

export interface PlainTransitionRow extends TransitionRowShared {
  phase: NodePhase;
  outcome: ForwardOutcome;
}

export interface RoutingTransitionRow extends TransitionRowShared {
  phase: "routing";
  outcome: ForwardOutcome;
  routingHalt: TransitionHaltDataOf<"requirements-routing">;
}

interface LoopBackRowShared extends TransitionRowShared {
  phase: NodePhase;
  outcome: LoopBackOutcome;
  // The implement model an edges.md traverse line names: the one in force (escalation ladder),
  // or the one the run's tier routes implement to (no implement ran in the round).
  traversalModel: "implement-in-force" | "implement-routed";
  retryContextFile?: string;
  capHalt: TransitionHaltDataOf<"loop-back-cap">;
  unreadableRecordHalt: TransitionHaltDataOf<"unreadable-record">;
}

export interface ImmediateLoopBackRow extends LoopBackRowShared {
  traversal: "immediate";
  // validation.md's heading for a taken validate loop-back; {edgeCount} is the traversal's count.
  retryValidationReportHeading?: string;
  // Escalation keeps its own ladder (resolveRetryStep), outside the edge counts: a row only
  // asks for it after its traversal and names the approval halt. Both or neither.
  escalationRetryReason?: string;
  escalationHalt?: TransitionHaltDataOf<"escalation-approval">;
}

export interface DeferredLoopBackRow extends LoopBackRowShared {
  traversal: Exclude<LoopBackTraversal, "immediate">;
  // A round recorded after its sessions re-reads edges.md; a record left unreadable halts here.
  unreadableTraversalHalt: TransitionHaltDataOf<"unreadable-record">;
}

export type LoopBackTransitionRow = ImmediateLoopBackRow | DeferredLoopBackRow;

// What a row's outcome and phase require of it is in its type: a loop-back row names its
// traversal and halts, a routing row its halt.
export type TransitionRow = PlainTransitionRow | RoutingTransitionRow | LoopBackTransitionRow;

export function isLoopBackRow(row: TransitionRow): row is LoopBackTransitionRow {
  return row.outcome.kind === "loop-back";
}

// A row as a table hands it over (a test's, later a named workflow's), every part its outcome
// or phase requires still unchecked: assertResolvableTable is what makes it a TransitionRow.
export interface UncheckedTransitionRow extends TransitionRowShared {
  phase: TransitionPhase;
  outcome: Exclude<TransitionOutcome, { kind: "halt" }> | ({ kind: "halt" } & TransitionHaltData);
  routingHalt?: TransitionHaltData;
  traversal?: LoopBackTraversal;
  traversalModel?: LoopBackRowShared["traversalModel"];
  retryContextFile?: string;
  retryValidationReportHeading?: string;
  capHalt?: TransitionHaltData;
  unreadableRecordHalt?: TransitionHaltData;
  unreadableTraversalHalt?: TransitionHaltData;
  escalationRetryReason?: string;
  escalationHalt?: TransitionHaltData;
}

// What a loop-back traverse line and a halt's detail lines read of the guard that sent them.
interface TriggerReading {
  triggerText: string;
  guardDetailLines: string[];
}

// What a matching guard hands over, by kind: a row reads only the kinds its outcome can use
// (guardMatchKindsRowReads), checked when the table is resolved.
export interface GuardMatchPartsByKind {
  plain: object;
  gate: { gateHalt: NodeHaltDecision };
  // Review's gate prints its own halt (reviewGate.ts) and hands the outcome.
  "printed-halt": { printedHaltOutcome: string };
  trigger: TriggerReading;
  "validation-failure": TriggerReading & { failureReport: string };
  "web-questions": TriggerReading & { webQuestions: string[] };
  routing: { routingState: ReturnType<typeof requirementsRoutingState> };
}

export type GuardMatchKind = keyof GuardMatchPartsByKind;

export type TransitionGuardMatch = {
  [Kind in GuardMatchKind]: { matchKind: Kind } & GuardMatchPartsByKind[Kind];
}[GuardMatchKind];

export type TransitionGuardMatchOf<Kinds extends GuardMatchKind> = Extract<TransitionGuardMatch, { matchKind: Kinds }>;

export function isGuardMatchOfKind<Kinds extends GuardMatchKind>(
  guardMatch: TransitionGuardMatch,
  matchKinds: readonly Kinds[],
): guardMatch is TransitionGuardMatchOf<Kinds> {
  return isOneOf(matchKinds, guardMatch.matchKind);
}

export interface TransitionGuardContext {
  row: TransitionRow;
  specDirectory: string;
  executionDirectory: string;
  complexityTier: ComplexityTier;
  pinnedComplexityTier: ComplexityTier | undefined;
  persistentResumeFlags: string;
  // The flags a review map halt resuming implement names: the model its edge would run.
  reviewGateImplementResumeFlags: () => string;
  validationOutcome: (ValidationOutcome & { repeatsPreviousFailure: boolean }) | undefined;
  requirementsRoutingAsked: boolean;
  passedNodes: ReadonlySet<PipelineNodeName>;
}

// undefined: the row does not apply. A guard that cannot read what it checks throws: a row
// never advances on a guess.
export type TransitionGuard = (guardContext: TransitionGuardContext) => TransitionGuardMatch | undefined;

const plainMatch: TransitionGuardMatchOf<"plain"> = { matchKind: "plain" };

function gateMatch(gateHalt: NodeHaltDecision | undefined): TransitionGuardMatchOf<"gate"> | undefined {
  return gateHalt ? { matchKind: "gate", gateHalt } : undefined;
}

function validationOutcomeOf(guardContext: TransitionGuardContext): NonNullable<TransitionGuardContext["validationOutcome"]> {
  if (guardContext.validationOutcome === undefined) {
    throw new Error(`guard ${guardContext.row.guard} at ${guardContext.row.fromNode} reads a validation result, and no validation ran`);
  }
  return guardContext.validationOutcome;
}

function failedValidationMatch(validationOutcome: ValidationOutcome): TransitionGuardMatchOf<"validation-failure"> {
  return {
    matchKind: "validation-failure",
    failureReport: validationOutcome.failureReport,
    guardDetailLines: [validationOutcome.failureReport],
    triggerText: validationOutcome.failingCheckNames.join(", "),
  };
}

// The kind of match each guard hands over: the guard registry is typed by it, and the table
// validator reads it to refuse a row whose outcome reads a part its guard never supplies.
export const guardMatchKinds = {
  always: "plain",
  "complexity-tier-is": "plain",
  "plan-open-questions": "gate",
  "solution-undecided": "gate",
  "tdd-cannot-run-tests": "gate",
  "tdd-plan-unsettled": "gate",
  "tdd-tests-not-red": "gate",
  "implement-open-questions": "gate",
  "unanswered-web-questions": "web-questions",
  "review-gate": "printed-halt",
  "review-approved": "plain",
  "review-requested-changes": "trigger",
  "validation-passed": "plain",
  "validation-repeats-previous-failure": "validation-failure",
  "validation-failed": "validation-failure",
  "requirements-rating-not-asked": "routing",
  "requirements-rating-not-asked-after-from-node": "routing",
} as const satisfies Record<string, GuardMatchKind>;

export type TransitionGuardKey = keyof typeof guardMatchKinds;

// A guard key names its check and never resolves it by the row's node, so a row cloned onto
// another node runs the same check there. The NEEDS-WEB guard reads the emitter's own document.
export const transitionGuards: {
  [Key in TransitionGuardKey]: (guardContext: TransitionGuardContext) => TransitionGuardMatchOf<(typeof guardMatchKinds)[Key]> | undefined;
} = {
  always: () => plainMatch,
  "complexity-tier-is": ({ row, complexityTier }) => (row.complexityTier === complexityTier ? plainMatch : undefined),
  "plan-open-questions": ({ specDirectory }) => gateMatch(planExitHaltDecision(specDirectory)),
  "solution-undecided": ({ specDirectory }) => gateMatch(solutionGateHaltDecision(specDirectory)),
  "tdd-cannot-run-tests": ({ executionDirectory, specDirectory }) => gateMatch(tddEntryHaltDecision(executionDirectory, specDirectory)),
  "tdd-plan-unsettled": ({ executionDirectory, specDirectory }) => gateMatch(tddExitHaltDecision(executionDirectory, specDirectory)),
  "tdd-tests-not-red": ({ executionDirectory, specDirectory }) => gateMatch(implementEntryHaltDecision(executionDirectory, specDirectory)),
  "implement-open-questions": ({ specDirectory }) => gateMatch(implementExitHaltDecision(specDirectory)),
  "unanswered-web-questions": ({ row, specDirectory }) => {
    const webQuestions = unansweredWebQuestions(row.fromNode, specDirectory);
    return webQuestions.length > 0
      ? { matchKind: "web-questions", webQuestions, guardDetailLines: webQuestions, triggerText: webQuestions[0] }
      : undefined;
  },
  // Prints its own halt: a missing verdict first, then the review map halts, which pre-empt
  // the verdict's edge and its loop-back cap.
  "review-gate": ({ specDirectory, persistentResumeFlags, reviewGateImplementResumeFlags }) => {
    const reviewGate = reviewGateBeforeVerdictEdge(specDirectory, persistentResumeFlags, reviewGateImplementResumeFlags());
    return reviewGate.haltOutcome !== undefined ? { matchKind: "printed-halt", printedHaltOutcome: reviewGate.haltOutcome } : undefined;
  },
  "review-approved": ({ specDirectory }) =>
    reviewVerdict(readSpecArtifact(specDirectory, reviewFileName)) === "APPROVE" ? plainMatch : undefined,
  "review-requested-changes": ({ specDirectory }) => {
    const reviewText = readSpecArtifact(specDirectory, reviewFileName);
    if (reviewVerdict(reviewText) !== "REQUEST_CHANGES") return undefined;
    const verdictLines = extractMarkerLines(reviewText, "VERDICT:");
    return {
      matchKind: "trigger",
      guardDetailLines: verdictLines,
      triggerText: (verdictLines.find((verdictLine) => verdictLine.includes("REQUEST_CHANGES")) ?? verdictLines[0] ?? "").trim(),
    };
  },
  "validation-passed": (guardContext) => (validationOutcomeOf(guardContext).passed ? plainMatch : undefined),
  // specs/0046 AC8: a retry that changed nothing in the failure halts before it spends a
  // loop-back or an escalation.
  "validation-repeats-previous-failure": (guardContext) => {
    const validationOutcome = validationOutcomeOf(guardContext);
    return !validationOutcome.passed && validationOutcome.repeatsPreviousFailure ? failedValidationMatch(validationOutcome) : undefined;
  },
  "validation-failed": (guardContext) => {
    const validationOutcome = validationOutcomeOf(guardContext);
    return validationOutcome.passed ? undefined : failedValidationMatch(validationOutcome);
  },
  // specs/0032: once per invocation. complexity.md's routing state decides what the pass does
  // (rate, bind a hand edit, or nothing).
  "requirements-rating-not-asked": ({ requirementsRoutingAsked, specDirectory, pinnedComplexityTier }) =>
    requirementsRoutingAsked
      ? undefined
      : { matchKind: "routing", routingState: requirementsRoutingState(specDirectory, pinnedComplexityTier !== undefined) },
  "requirements-rating-not-asked-after-from-node": ({ row, requirementsRoutingAsked, passedNodes, specDirectory, pinnedComplexityTier }) =>
    requirementsRoutingAsked || !passedNodes.has(row.fromNode)
      ? undefined
      : { matchKind: "routing", routingState: requirementsRoutingState(specDirectory, pinnedComplexityTier !== undefined) },
};

export const triggerMatchKinds = ["trigger", "validation-failure", "web-questions"] as const;

// The match kinds a row's outcome can read; undefined when it reads nothing of the match. A
// traverse line reads the trigger text, a validation report rewrite the failure report, a
// web-research round the questions, a gate halt its decision or printed outcome.
export function guardMatchKindsRowReads(row: UncheckedTransitionRow): readonly GuardMatchKind[] | undefined {
  const rewritesValidationReport = (haltData: TransitionHaltData | undefined): boolean =>
    haltData !== undefined && "validationReportHeading" in haltData && haltData.validationReportHeading !== undefined;
  if (row.phase === "routing") return ["routing"];
  if (row.outcome.kind === "loop-back") {
    if (row.traversal !== "immediate") return ["web-questions"];
    return row.retryValidationReportHeading !== undefined || rewritesValidationReport(row.capHalt)
      ? ["validation-failure"]
      : triggerMatchKinds;
  }
  if (row.outcome.kind !== "halt") return undefined;
  if (row.outcome.haltKind === "gate") return ["gate", "printed-halt"];
  if (rewritesValidationReport(row.outcome)) return ["validation-failure"];
  return "appendGuardDetailLines" in row.outcome && row.outcome.appendGuardDetailLines ? triggerMatchKinds : undefined;
}

export const transitionHaltKinds: { [Kind in TransitionHaltKind]: (haltSite: TransitionHaltSite<Kind>) => string } = {
  gate: haltAtGate,
  "stage-output": haltOnStageOutput,
  "loop-back-cap": haltAtLoopBackCap,
  "unreadable-record": haltOnUnreadableRecord,
  "retry-implement": haltForImplementRetry,
  "escalation-approval": haltForEscalationApproval,
  "requirements-routing": haltOnRequirementsRouting,
};

// What a node does between its entry and marker rows. A code gate (validation) is never picked
// by a --stages list: it runs when an advance row leads to it.
export interface TransitionNode {
  action: "agent-session" | "validation";
  // implement's model comes from the escalation ladder on a full run.
  model?: "implement-ladder";
  // After a session that passed its output check: push and the merge request.
  afterSession?: "publish";
  // Its retry prompt reads a failure report (validation.md, review.md): the one node a
  // --stages list may start on a retry context with.
  retriesOnFailureReport?: true;
}

export const transitionNodes: Record<PipelineNodeName, TransitionNode> = {
  plan: { action: "agent-session" },
  research: { action: "agent-session" },
  "web-research": { action: "agent-session" },
  solution: { action: "agent-session" },
  tdd: { action: "agent-session" },
  implement: { action: "agent-session", model: "implement-ladder", retriesOnFailureReport: true },
  validate: { action: "validation" },
  review: { action: "agent-session" },
  "merge-request": { action: "agent-session", afterSession: "publish" },
};

// A --stages list runs in pipeline order, whatever order it was typed in.
export function listedNodesInPipelineOrder(listedStages: readonly string[]): PipelineNodeName[] {
  return pipelineStages
    .map((stageDefinition): string => stageDefinition.stageName)
    .filter((stageName): stageName is PipelineNodeName => Object.hasOwn(transitionNodes, stageName) && listedStages.includes(stageName));
}

// The first session of an invocation takes the retry context. A list honors one only when it
// starts on the node whose retry reads a failure report: any other first stage would get its
// own retry prompt (plan's NEEDS-WEB fold-in over review.md) and lose its interactive session.
// The CLI's refusal, the interpreter and every printed resume command read this one rule.
export function listedRunHonorsRetryContext(listedStages: readonly string[]): boolean {
  const firstListedNode = listedNodesInPipelineOrder(listedStages)[0];
  return firstListedNode !== undefined && transitionNodes[firstListedNode].retriesOnFailureReport === true;
}

// Null when the flag is usable: with --from implement on a full run, or on a --stages list
// that starts on implement, and only on a spec folder that can hold the file.
export function retryContextRefusal(
  listedStages: readonly string[] | undefined,
  startNode: string | undefined,
  resumesSpec: boolean,
): string | undefined {
  const honored = listedStages
    ? listedRunHonorsRetryContext(listedStages)
    : isPipelineNodeName(startNode) && transitionNodes[startNode].retriesOnFailureReport === true;
  if (!honored) return "--retry-context only applies when resuming with --from implement, or with a --stages list that starts on implement";
  if (!resumesSpec) return "--retry-context names a file in the run's spec folder, so it requires --spec";
  return undefined;
}

// A --stages list picks the agent sessions of this registry. Any other name — tickets, a typo,
// or validate, a node the walk only reaches behind implement — would run nothing and still pay
// for the worktree and the first rating, so it is refused before either.
export function listedStagesRefusal(listedStages: readonly string[]): string | undefined {
  const listableStageNames = Object.entries(transitionNodes)
    .filter(([, transitionNode]) => transitionNode.action === "agent-session")
    .map(([nodeName]) => nodeName);
  const refusedStageNames = listedStages.filter((stageName) => !listableStageNames.includes(stageName));
  if (refusedStageNames.length === 0) return undefined;
  const ticketsHint = refusedStageNames.includes("tickets") ? "; tickets runs outside the pipeline: devpipe tickets <doc>" : "";
  const validateHint = refusedStageNames.includes("validate")
    ? "; validate is a code gate, not a stage: it runs behind implement (--stages implement) or on a resume --from validate"
    : "";
  return (
    `--stages names ${refusedStageNames.map((stageName) => JSON.stringify(stageName)).join(", ")}, not a pipeline stage — ` +
    `list only ${listableStageNames.join(", ")}${ticketsHint}${validateHint}`
  );
}

// web-research is a bench stage: no full-run edge row leaves it, so a resume from it could
// never finish. Its two ways in are named instead.
export function startNodeRefusal(startNode: string): string | undefined {
  if (startNode === "web-research") {
    return (
      "--from web-research is not a resume point: web-research runs when plan or research emits NEEDS-WEB: (resume --from that stage), " +
      "or on its own with --stages web-research"
    );
  }
  if (!isPipelineNodeName(startNode)) return `--from must be one of: ${pipelineNodeNames.join(", ")}`;
  return undefined;
}

// The output halt is not a row: every agent session has it.
export const stageOutputHaltData: TransitionHaltDataOf<"stage-output"> = { haltKind: "stage-output", resumeFlags: "attempt" };

const everyRunMode = (): TransitionRunMode[] => ["full", "stages"];

// An entry gate halts before the node's session, so it never names that session's flags; an
// exit gate resuming the node just run names the flags of its attempt (implement's model).
const entryGateHalt = (): ForwardOutcome => ({ kind: "halt", haltKind: "gate", resumeFlags: "persistent" });
const exitGateHalt = (): ForwardOutcome => ({ kind: "halt", haltKind: "gate", resumeFlags: "attempt" });

function gateRow(fromNode: PipelineNodeName, phase: "entry" | "exit", guard: TransitionGuardKey): TransitionRow {
  return { fromNode, phase, guard, runModes: everyRunMode(), outcome: phase === "entry" ? entryGateHalt() : exitGateHalt() };
}

// A full run re-enters the emitter through its node path and resumes --from it; a --stages run
// retries the emitter in place, resumes the listed stages from it, and runs no round when the
// list names web-research itself. The cap halt's reason names the emitter's document.
function webResearchRows(emitterNode: "plan" | "research", questionDocument: string): TransitionRow[] {
  const edgeName = `${emitterNode}→web-research` as const;
  const capReasonPrefix = `NEEDS-WEB lines remain in ${questionDocument} — `;
  const markerRow = {
    fromNode: emitterNode,
    phase: "marker",
    guard: "unanswered-web-questions",
    retryContextFile: webResearchFileName,
  } as const;
  return [
    {
      ...markerRow,
      runModes: ["full"],
      outcome: { kind: "loop-back", edgeName },
      traversal: "after-emitter-folds-in",
      traversalModel: "implement-in-force",
      capHalt: { haltKind: "loop-back-cap", reasonPrefix: capReasonPrefix, appendGuardDetailLines: true, offersRoundSkip: true },
      unreadableRecordHalt: { haltKind: "unreadable-record", appendGuardDetailLines: true },
      unreadableTraversalHalt: { haltKind: "unreadable-record" },
    },
    {
      ...markerRow,
      runModes: ["stages"],
      unlessListed: "web-research",
      outcome: { kind: "loop-back", edgeName },
      traversal: "after-inline-retry",
      traversalModel: "implement-routed",
      capHalt: { haltKind: "loop-back-cap", reasonPrefix: capReasonPrefix, appendGuardDetailLines: true, resumesListedStages: true },
      unreadableRecordHalt: { haltKind: "unreadable-record", appendGuardDetailLines: true, resumesListedStages: true },
      unreadableTraversalHalt: { haltKind: "unreadable-record", resumesListedStages: true },
    },
  ];
}

// A halt that resumes implement after it failed a gate names the model that failed: the
// persistent flags carry only a human's override, so after an escalation they would resume
// on the routed model that already failed. --stages runs halt where a full run loops back.
const validateEdgeRows: TransitionRow[] = [
  {
    fromNode: "validate",
    phase: "edge",
    guard: "validation-passed",
    runModes: everyRunMode(),
    outcome: { kind: "advance", toNode: "review" },
  },
  {
    fromNode: "validate",
    phase: "edge",
    guard: "validation-repeats-previous-failure",
    runModes: ["full"],
    outcome: {
      kind: "halt",
      haltKind: "retry-implement",
      haltReason:
        "validation failure unchanged since the previous attempt — the last implement retry changed nothing in the worktree or the failure",
      resumeNode: "implement",
      resumeFlags: "implement-in-force",
      retryContextFile: validationFileName,
      validationReportHeading: "# Validation failures (unchanged)",
      appendGuardDetailLines: true,
    },
  },
  {
    fromNode: "validate",
    phase: "edge",
    guard: "validation-failed",
    runModes: ["full"],
    outcome: { kind: "loop-back", edgeName: "validate→implement" },
    traversal: "immediate",
    traversalModel: "implement-in-force",
    retryContextFile: validationFileName,
    retryValidationReportHeading: "# Validation failures (attempt {edgeCount})",
    capHalt: {
      haltKind: "loop-back-cap",
      reasonPrefix: "validation still failing — ",
      resumeNode: "implement",
      resumeFlags: "implement-in-force",
      retryContextFile: validationFileName,
      validationReportHeading: "# Validation failures (final attempt)",
      appendGuardDetailLines: true,
    },
    unreadableRecordHalt: { haltKind: "unreadable-record" },
    escalationRetryReason: "validation retry",
    escalationHalt: { haltKind: "escalation-approval", resumeNode: "implement" },
  },
  {
    fromNode: "validate",
    phase: "edge",
    guard: "validation-failed",
    runModes: ["stages"],
    outcome: {
      kind: "halt",
      haltKind: "retry-implement",
      haltReason: "validation failed",
      resumeNode: "implement",
      resumeFlags: "persistent",
      retryContextFile: validationFileName,
      validationReportHeading: "# Validation failures",
      appendGuardDetailLines: true,
    },
  },
];

const reviewEdgeRows: TransitionRow[] = [
  {
    fromNode: "review",
    phase: "edge",
    guard: "review-approved",
    runModes: everyRunMode(),
    outcome: { kind: "advance", toNode: "merge-request" },
  },
  {
    fromNode: "review",
    phase: "edge",
    guard: "review-requested-changes",
    runModes: ["full"],
    outcome: { kind: "loop-back", edgeName: "review→implement" },
    traversal: "immediate",
    traversalModel: "implement-in-force",
    retryContextFile: reviewFileName,
    capHalt: {
      haltKind: "loop-back-cap",
      reasonPrefix: "review still requesting changes — ",
      resumeNode: "implement",
      resumeFlags: "implement-in-force",
      retryContextFile: reviewFileName,
      appendGuardDetailLines: true,
    },
    unreadableRecordHalt: { haltKind: "unreadable-record" },
    escalationRetryReason: "review iteration",
    escalationHalt: { haltKind: "escalation-approval", resumeNode: "implement" },
  },
  {
    fromNode: "review",
    phase: "edge",
    guard: "review-requested-changes",
    runModes: ["stages"],
    outcome: {
      kind: "halt",
      haltKind: "retry-implement",
      haltReason: "review requested changes",
      resumeNode: "implement",
      resumeFlags: "persistent",
      retryContextFile: reviewFileName,
    },
  },
];

export const pipelineTransitionTable: TransitionRow[] = [
  // The second rating, ahead of the first node past plan: a full run (fresh or resumed) rates
  // before its first non-plan node; a --stages run only once plan passed in this invocation.
  {
    fromNode: "plan",
    phase: "routing",
    guard: "requirements-rating-not-asked",
    runModes: ["full"],
    outcome: { kind: "advance" },
    routingHalt: { haltKind: "requirements-routing" },
  },
  {
    fromNode: "plan",
    phase: "routing",
    guard: "requirements-rating-not-asked-after-from-node",
    runModes: ["stages"],
    outcome: { kind: "advance" },
    routingHalt: { haltKind: "requirements-routing", resumesListedStages: true },
  },
  ...complexityTiers.flatMap((complexityTier) =>
    pipelineNodeNames
      .filter((nodeName) => stageSkippedAtTier(nodeName, complexityTier))
      .map(
        (nodeName): TransitionRow => ({
          fromNode: nodeName,
          phase: "skip",
          guard: "complexity-tier-is",
          complexityTier,
          runModes: everyRunMode(),
          outcome: { kind: "advance" },
        }),
      ),
  ),
  gateRow("tdd", "entry", "tdd-cannot-run-tests"),
  // On every path into implement, so a hand fix resumed --from implement is checked too.
  gateRow("implement", "entry", "tdd-tests-not-red"),
  ...webResearchRows("plan", requirementsFileName),
  ...webResearchRows("research", researchFileName),
  // Exit rows read after the node's NEEDS-WEB round, so a question web-research answered never halts.
  gateRow("plan", "exit", "plan-open-questions"),
  gateRow("solution", "exit", "solution-undecided"),
  gateRow("tdd", "exit", "tdd-plan-unsettled"),
  gateRow("implement", "exit", "implement-open-questions"),
  gateRow("review", "exit", "review-gate"),
  ...keysOf(nodeAfter).flatMap((fromNode): TransitionRow[] => {
    const toNode = nodeAfter[fromNode];
    return toNode === undefined
      ? []
      : [{ fromNode, phase: "edge", guard: "always", runModes: everyRunMode(), outcome: { kind: "advance", toNode } }];
  }),
  ...validateEdgeRows,
  ...reviewEdgeRows,
  { fromNode: "merge-request", phase: "edge", guard: "always", runModes: everyRunMode(), outcome: { kind: "end" } },
  // Only a --stages list runs web-research as a node of its own.
  { fromNode: "web-research", phase: "edge", guard: "always", runModes: ["stages"], outcome: { kind: "advance", toNode: "solution" } },
];
