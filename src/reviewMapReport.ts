import { relative } from "node:path";
import { gitRawOutput } from "./git.js";
import { reviewMapFindings } from "./specFormat.js";
import { canonicalPath } from "./specRepository.js";
import { formatReviewMapReport, paint } from "./terminal.js";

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
