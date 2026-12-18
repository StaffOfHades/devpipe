import { relative } from "node:path";
import { gitRawOutput } from "../git.js";
import { formatReviewMapReport, paint } from "../terminal.js";
import { resolveRetryStep } from "../router.js";
import { canonicalPath, readSpecArtifact } from "../specRepository.js";
import {
  reviewFileName,
  reviewMapFindings,
  reviewMapHaltCondition,
  reviewVerdict,
  type ReviewVerdict,
} from "../specFormat.js";
import type { PipelineNodeName } from "./nodes.js";
import { issueResumeFlagsOf, haltPipeline } from "./halt.js";

// The changed files the map must place: name-only with rename detection lists a renamed file
// by its new path and a deleted one by its old path, without --stat's truncated names. Paths
// inside the spec folder are the run's working documents, never reviewed code.
export function reviewMapChangedPaths(repositoryDirectory: string, diffRange: string, specDirectory?: string): string[] {
  const changedPaths = gitRawOutput(repositoryDirectory, ["diff", "--name-only", "-M", "-z", diffRange])
    .split("\0")
    .filter((changedPath) => changedPath !== "");
  if (specDirectory === undefined) return changedPaths;
  const specFolderPrefix = `${relative(canonicalPath(repositoryDirectory), canonicalPath(specDirectory))}/`;
  return changedPaths.filter((changedPath) => !changedPath.startsWith(specFolderPrefix));
}

// Print-only (AC3), like the format line: a failure to compute it is printed, never raised.
export function reviewMapReport(specDirectory: string, readChangedPaths: () => string[]): string {
  try {
    return formatReviewMapReport(reviewMapFindings(readChangedPaths(), specDirectory));
  } catch (reviewMapError) {
    return paint(`review map: check failed — ${reviewMapError instanceof Error ? reviewMapError.message : String(reviewMapError)}`, "dim");
  }
}

export interface ReviewMapHaltDecision {
  haltReason: string;
  detailLines: string[];
  resumeNode: PipelineNodeName;
  retryContextFileName?: string;
}

// The AC8 halts run after the verdict gate and before its edge, pre-empting another implement
// round. Resuming at the node the verdict would have chosen is the human's go-ahead; only a
// missing tier 1 file needs the review itself rerun.
export function reviewMapHaltDecision(
  specDirectory: string,
  verdict: ReviewVerdict,
): ReviewMapHaltDecision | undefined {
  const haltCondition = reviewMapHaltCondition(specDirectory);
  if (!haltCondition) return undefined;
  const { haltReason, detailLines } = haltCondition;
  if (haltCondition.reviewMustRerun) return { haltReason, detailLines, resumeNode: "review" };
  if (verdict === "APPROVE") return { haltReason, detailLines, resumeNode: "merge-request" };
  return { haltReason, detailLines, resumeNode: "implement", retryContextFileName: reviewFileName };
}

export type ReviewGateResult =
  | { haltOutcome: string; verdict?: undefined }
  | { haltOutcome?: undefined; verdict: ReviewVerdict };

// The implement model the REQUEST_CHANGES edge would run next, for a map halt that pre-empts
// the edge: a failed review still costs the rung it would have cost. A step that needs
// permission is not taken — the map halt asks the human one question, and climbing past the
// auto-escalation cap keeps its own approval halt at the next failed gate.
export function implementModelAfterPreemptedReviewEdge(
  currentImplementModelIdentifier: string,
  startingImplementModelIdentifier: string,
  sameModelRetrySpent: boolean,
): string {
  const retryStep = resolveRetryStep(currentImplementModelIdentifier, startingImplementModelIdentifier, sameModelRetrySpent);
  return retryStep.decision === "escalate" ? retryStep.nextModelIdentifier : currentImplementModelIdentifier;
}

// Built from the issue reference, never from the persistent flags: those already carry
// --implement-model after an override, and the resume command must name exactly one.
export function implementResumeFlagsAfterPreemptedReviewEdge(
  issueReference: string | undefined,
  currentImplementModelIdentifier: string,
  startingImplementModelIdentifier: string,
  sameModelRetrySpent: boolean,
): string {
  const implementModelOfReviewEdge = implementModelAfterPreemptedReviewEdge(
    currentImplementModelIdentifier,
    startingImplementModelIdentifier,
    sameModelRetrySpent,
  );
  return `${issueResumeFlagsOf(issueReference)} --implement-model ${implementModelOfReviewEdge}`;
}

// The one gate every review end passes, in the loop and on --stages runs, before its verdict's
// edge. Order matters: a missing verdict halts first, since a map is not judged without a
// review; the AC8 map halts come next, so they pre-empt the REQUEST_CHANGES → implement edge
// and the loop's iteration cap, which callers consult only once a verdict is returned.
// implementResumeFlags replace the persistent flags on a halt that resumes at implement, so
// the loop can name the model its edge would have run.
export function reviewGateBeforeVerdictEdge(
  specDirectory: string,
  persistentResumeFlags: string,
  implementResumeFlags = persistentResumeFlags,
): ReviewGateResult {
  const verdict = reviewVerdict(readSpecArtifact(specDirectory, reviewFileName));
  if (verdict === "MISSING") {
    return { haltOutcome: haltPipeline("review.md has no VERDICT line", [], specDirectory, "review", persistentResumeFlags) };
  }
  const haltDecision = reviewMapHaltDecision(specDirectory, verdict);
  if (!haltDecision) return { verdict };
  const retryContextFlag = haltDecision.retryContextFileName ? ` --retry-context ${haltDecision.retryContextFileName}` : "";
  const resumeFlags = haltDecision.resumeNode === "implement" ? implementResumeFlags : persistentResumeFlags;
  return {
    haltOutcome: haltPipeline(
      haltDecision.haltReason,
      haltDecision.detailLines,
      specDirectory,
      haltDecision.resumeNode,
      `${resumeFlags}${retryContextFlag}`,
    ),
  };
}
