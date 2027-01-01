import { isOneOf } from "../platform/narrowing.js";
import { stageDefinitionByName, type PipelineStageDefinition, type StageName } from "../stage/stages.js";

export type PipelineNodeName = Exclude<StageName, "tickets"> | "validate";

// The nodes a full run walks, in order — not every node name. web-research is absent on
// purpose: a bench stage, reached only by a NEEDS-WEB loop-back or a --stages list, so it is
// never walked, tier-skipped or resumed --from.
export const pipelineNodeNames: PipelineNodeName[] = [
  "plan",
  "research",
  "solution",
  "tdd",
  "implement",
  "validate",
  "review",
  "merge-request",
];

// Every node but validate is a stage; validate is code and has no definition to run.
export function stageDefinitionOfNode(nodeName: PipelineNodeName): PipelineStageDefinition {
  if (nodeName === "validate") throw new Error("validate is a code gate, not a stage: it has no stage definition");
  return stageDefinitionByName(nodeName);
}

export type LoopBackEdgeName = "validate→implement" | "review→implement" | "plan→web-research" | "research→web-research";

export interface LoopBackEdge {
  edgeName: LoopBackEdgeName;
  fromNode: PipelineNodeName;
  toNode: PipelineNodeName;
  trigger: string;
  softCap: number;
}

// specs/0046: every loop-back is a row here, counted from edges.md in the spec folder, so a
// cap holds across resumes. A new loop-back is a new row plus a transition row naming it
// (transitionTable.ts); no site keeps a counter of its own.
export const loopBackEdges: readonly LoopBackEdge[] = [
  { edgeName: "validate→implement", fromNode: "validate", toNode: "implement", trigger: "gate: validate", softCap: 2 },
  { edgeName: "review→implement", fromNode: "review", toNode: "implement", trigger: "verdict: REQUEST_CHANGES", softCap: 2 },
  { edgeName: "plan→web-research", fromNode: "plan", toNode: "web-research", trigger: "marker: NEEDS-WEB:", softCap: 1 },
  { edgeName: "research→web-research", fromNode: "research", toNode: "web-research", trigger: "marker: NEEDS-WEB:", softCap: 1 },
];

// Overridable per repository by `maximumLoopBacksPerRun` in the base commit's .devpipe.json.
export const defaultMaximumLoopBacksPerRun = 5;

export function isPipelineNodeName(candidate: unknown): candidate is PipelineNodeName {
  return isOneOf(pipelineNodeNames, candidate);
}

// Total over the declared names: a name without a row is a defect in loopBackEdges itself.
export function loopBackEdgeOf(edgeName: LoopBackEdgeName): LoopBackEdge {
  const loopBackEdge = loopBackEdgeNamed(edgeName);
  if (loopBackEdge === undefined) throw new Error(`loop-back edge ${edgeName} has no row in loopBackEdges`);
  return loopBackEdge;
}

export function loopBackEdgeNamed(edgeName: string): LoopBackEdge | undefined {
  return loopBackEdges.find((loopBackEdge) => loopBackEdge.edgeName === edgeName);
}

// The edge a node leaves by once its gates pass; a tier that skips a node leaves by the same
// one. The transition table's unconditional forward rows are built from this record.
// Validate, review and merge-request are absent: validate leaves by its result, review by its
// verdict, and merge-request ends the run — rows of their own in the table.
export const nodeAfter: Partial<Record<PipelineNodeName, PipelineNodeName>> = {
  plan: "research",
  research: "solution",
  solution: "tdd",
  tdd: "implement",
  implement: "validate",
};
