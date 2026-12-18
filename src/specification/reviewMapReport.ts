import { relative } from "node:path";
import { gitRawOutput } from "../platform/git.js";
import { reviewMapFindings, type ReviewMapFindings } from "./specFormat.js";
import { canonicalPath } from "./specRepository.js";
import { paint } from "../platform/terminal.js";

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

// Print-only, beside the format line: names what the human would otherwise read blind.
export function formatReviewMapReport(reviewMapFindings: ReviewMapFindings): string {
  const reportLines: string[] = [];
  if (reviewMapFindings.missingMapFiles.length > 0) {
    reportLines.push(`review map: missing ${reviewMapFindings.missingMapFiles.join(", ")}`);
  }
  if (reviewMapFindings.unplacedPaths.length > 0) {
    reportLines.push(`review map: in no tier — ${reviewMapFindings.unplacedPaths.join(", ")}`);
  }
  if (reviewMapFindings.pathsInSeveralTiersWithoutRanges.length > 0) {
    reportLines.push(
      `review map: in more than one tier without line ranges — ${reviewMapFindings.pathsInSeveralTiersWithoutRanges.join(", ")}`,
    );
  }
  if (reportLines.length === 0) return paint("review map: complete", "dim");
  return reportLines.map((reportLine) => paint(reportLine, "yellow")).join("\n");
}

// Print-only (AC3), like the format line: a failure to compute it is printed, never raised.
export function reviewMapReport(specDirectory: string, readChangedPaths: () => string[]): string {
  try {
    return formatReviewMapReport(reviewMapFindings(readChangedPaths(), specDirectory));
  } catch (reviewMapError) {
    return paint(`review map: check failed — ${reviewMapError instanceof Error ? reviewMapError.message : String(reviewMapError)}`, "dim");
  }
}
