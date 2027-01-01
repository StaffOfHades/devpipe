import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitOutput } from "../platform/git.js";
import { extractMarkerLines } from "./specMarkers.js";

// Bump when the spec-authoring skill's mechanical rules or a marker line's shape change:
// archived runs carry the version they were written under, so a later reader can adapt
// instead of guessing (specs/0019). The archive itself is never rewritten.
export const specFormatVersion = 3;

export const specDocumentLineCap = 160;

// A trailing newline does not open another line.
export function documentLineCount(documentText: string): number {
  return documentText.split("\n").filter((line, index, lines) => index < lines.length - 1 || line !== "").length;
}

export function parseSpecFormatVersion(documentText: string): number | undefined {
  const versionText = extractMarkerLines(documentText, "SPEC-FORMAT:")[0]
    ?.replace(/^\s*SPEC-FORMAT:\s*/, "")
    .trim();
  return versionText && /^\d+$/.test(versionText) ? Number(versionText) : undefined;
}

// The devpipe that wrote the documents, as a short commit; "unknown" when devpipe runs
// from an install without its git history. A release snapshot (scripts/release.mjs)
// carries its commit in a file: it sits inside the checkout, where git would name
// whatever is checked out now instead of what the snapshot was built from.
export function devpipeCommit(): string {
  try {
    const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));
    const releaseCommitFilePath = join(devpipeRoot, "release-commit");
    if (existsSync(releaseCommitFilePath)) return readFileSync(releaseCommitFilePath, "utf8").trim() || "unknown";
    return gitOutput(devpipeRoot, ["rev-parse", "--short", "HEAD"]);
  } catch {
    return "unknown";
  }
}

export function specFormatStampLines(): string {
  return `SPEC-FORMAT: ${specFormatVersion}\nDEVPIPE-COMMIT: ${devpipeCommit()}\n`;
}
