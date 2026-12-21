// Every file code reads or writes by name: the working spec folder's, tickets.md beside the
// document it breaks down, and the standalone review workspace's mr.md and post-body.md. The
// stage prompts' prose names them as text.
export const taskFileName = "task.md";
export const baseCommitFileName = "base-commit.md";
export const complexityFileName = "complexity.md";
export const issueFileName = "issue.md";
export const issueExtrasFileName = "issue-extras.md";
export const ticketSummaryFileName = "issue-summary.md";
export const requirementsFileName = "requirements.md";
export const researchFileName = "research.md";
export const webResearchFileName = "web-research.md";
export const solutionFileName = "solution.md";
export const tddPlanFileName = "plan.md";
export const implementationNotesFileName = "implementation-notes.md";
export const validationFileName = "validation.md";
// The loop-back record (specs/0046): code-written, never linted, never announced to a stage.
export const edgesFileName = "edges.md";
export const reviewFileName = "review.md";
export const mergeRequestFileName = "merge-request.md";
export const ticketNoteFileName = "ticket-note.md";
export const publishRecordFileName = "publish.md";
export const cleanupRecordFileName = "cleanup.md";
export const ticketsFileName = "tickets.md";
export const mergeRequestRecordFileName = "mr.md";
export const reviewPostBodyFileName = "post-body.md";

// The review map (specs/0024): where the human's reading time goes, one file per tier plus a
// coverage map, each its own file so every one stays under the line cap.
export const reviewCoverageFileName = "review-coverage.md";
export const reviewMapFiles = [
  { fileName: "review-tier-1.md", title: "Tier 1 — Must review" },
  { fileName: "review-tier-2.md", title: "Tier 2 — Verify the assumption" },
  { fileName: "review-tier-3.md", title: "Tier 3 — Read and believed safe" },
  { fileName: "review-tier-4.md", title: "Tier 4 — Safe to skip" },
  { fileName: reviewCoverageFileName, title: "Coverage map" },
] as const;
export const reviewMapFileNames: string[] = reviewMapFiles.map((mapFile) => mapFile.fileName);
export const reviewTierFileNames = reviewMapFileNames.filter((fileName) => fileName !== reviewCoverageFileName);
export const reviewTierOneFileName = reviewTierFileNames[0];

// Not exempt from the lint as an append-only log (specs/0028): its cap finding is print-only too.
export const observationsFileName = "observations.md";
