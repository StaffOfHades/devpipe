import { join } from "node:path";
import { gitOutput } from "../platform/git.js";
import { baseCommitFileName } from "../specification/specFileNames.js";
import { specFormatStampLines } from "../specification/specFormat.js";
import { extractMarkerLines } from "../specification/specMarkers.js";
import { readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";

export function recordedBaseCommitSha(specDirectory: string): string | undefined {
  return parseBaseCommitSha(readSpecArtifact(specDirectory, baseCommitFileName));
}

export function parseBaseCommitSha(documentText: string): string | undefined {
  const shaCandidate = extractMarkerLines(documentText, "BASE-COMMIT:")[0]
    ?.replace(/^\s*BASE-COMMIT:\s*/, "")
    .trim();
  return shaCandidate && /^[0-9a-f]{7,40}$/i.test(shaCandidate) ? shaCandidate : undefined;
}

// The run's base is a commit recorded in the spec folder, not a repository tag: tags
// are shared by every worktree of a repository, so a tag would be clobbered by the next
// concurrent run and the reviewer would diff against a stranger's start.
export function recordBaseCommit(specDirectory: string, executionDirectory: string): void {
  const headSha = gitOutput(executionDirectory, ["rev-parse", "HEAD"]);
  writeSpecFile(specDirectory, baseCommitFileName, `BASE-COMMIT: ${headSha}\n${specFormatStampLines()}`);
}

// Runs started before base-commit.md existed carry a pipeline-start tag; adopt it once.
export function readBaseCommitSha(specDirectory: string, executionDirectory: string): string {
  const recordedSha = parseBaseCommitSha(readSpecArtifact(specDirectory, baseCommitFileName));
  if (recordedSha) return recordedSha;
  try {
    const legacyTagSha = gitOutput(executionDirectory, ["rev-parse", "pipeline-start^{commit}"]);
    writeSpecFile(specDirectory, baseCommitFileName, `BASE-COMMIT: ${legacyTagSha}\n${specFormatStampLines()}`);
    return legacyTagSha;
  } catch {
    throw new Error(
      `base commit unknown: write ${join(specDirectory, baseCommitFileName)} with ` +
        `'BASE-COMMIT: <sha>' (the commit the run started from)`,
    );
  }
}

// tdd's record is bounded by the run's base; a spec folder seeded before base-commit.md
// existed adopts the legacy tag like review does, and with neither there is no tdd record.
export function tddBaseCommitSha(specDirectory: string, executionDirectory: string): string | undefined {
  try {
    return readBaseCommitSha(specDirectory, executionDirectory);
  } catch {
    return undefined;
  }
}
