import type { StageName } from "../stage/stages.js";

export type PipelineNodeName = Exclude<StageName, "tickets"> | "validate";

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

export const maximumValidationRetries = 2;
export const maximumReviewIterations = 2;

// The edge a node leaves by once its gates pass; a tier that skips a node leaves by the same
// one. Validate, review and merge-request are absent: validate leaves by its result, review by
// its verdict, and merge-request ends the run.
export const nodeAfter: Partial<Record<PipelineNodeName, PipelineNodeName>> = {
  plan: "research",
  research: "solution",
  solution: "tdd",
  tdd: "implement",
  implement: "validate",
};
