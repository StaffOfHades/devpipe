import { resolveRetryStep } from "../routing/router.js";
import { readSpecArtifact } from "../specification/specRepository.js";
import { reviewFileName } from "../specification/specFileNames.js";
import { reviewMapHaltCondition } from "../specification/reviewMap.js";
import { formatUnreadVerdictLines, reviewVerdict, unreadVerdict, type ReviewVerdict } from "../specification/specMarkers.js";
import type { PipelineNodeName } from "./nodes.js";
import { issueResumeFlagsOf, haltPipeline, resumeCommand } from "./halt.js";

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
// A verdict line the gate does not read is the exception: its halt offers resume commands that
// never come back here, so the map is judged in that halt too.
// implementResumeFlags replace the persistent flags on a halt that resumes at implement, so
// the loop can name the model its edge would have run.
export function reviewGateBeforeVerdictEdge(
  specDirectory: string,
  persistentResumeFlags: string,
  implementResumeFlags = persistentResumeFlags,
): ReviewGateResult {
  const reviewDocument = readSpecArtifact(specDirectory, reviewFileName);
  const verdict = reviewVerdict(reviewDocument);
  if (verdict === "MISSING") {
    const unreadReviewVerdict = unreadVerdict(reviewDocument);
    if (unreadReviewVerdict === undefined) {
      return { haltOutcome: haltPipeline("review.md has no VERDICT line", [], specDirectory, "review", persistentResumeFlags) };
    }
    // Entering the review node retires review.md and writes a new one, so the printed
    // `--from review` throws a hand-fixed line away. The fix is one line: the human who makes
    // it resumes at the node the fixed verdict chooses, as after a review map halt. Those
    // commands skip this gate, so the map conditions are answered here: one that needs the
    // review rerun withdraws them, the others are shown beside them — resuming is the go-ahead
    // for the map as it is for the verdict.
    const mapHaltCondition = reviewMapHaltCondition(specDirectory);
    const unreadVerdictLines = [...formatUnreadVerdictLines(reviewFileName, unreadReviewVerdict), `  ${unreadReviewVerdict.hint}`];
    const detailLines = mapHaltCondition?.reviewMustRerun
      ? [...unreadVerdictLines, `  ↳ a hand fix cannot be kept: ${mapHaltCondition.haltReason}. ${mapHaltCondition.detailLines.join(" ")}`]
      : [
          ...unreadVerdictLines,
          "  ↳ --from review writes a new review and retires this one, a hand fix included. To keep a fix, resume by its verdict:",
          `      APPROVE          ${resumeCommand(specDirectory, persistentResumeFlags, "--from merge-request")}`,
          `      REQUEST_CHANGES  ${resumeCommand(specDirectory, `${implementResumeFlags} --retry-context ${reviewFileName}`, "--from implement")}`,
          ...(mapHaltCondition
            ? [`  ↳ resuming by the verdict also accepts the review map as written: ${mapHaltCondition.haltReason}`, ...mapHaltCondition.detailLines.map((detailLine) => `      ${detailLine}`)]
            : []),
        ];
    return {
      haltOutcome: haltPipeline(`review.md has ${unreadReviewVerdict.description}`, detailLines, specDirectory, "review", persistentResumeFlags),
    };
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
