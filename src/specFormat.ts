import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Bump when the spec-authoring skill's mechanical rules or a marker line's shape change:
// archived runs carry the version they were written under, so a later reader can adapt
// instead of guessing (specs/0019). The archive itself is never rewritten.
export const specFormatVersion = 2;

export const specDocumentLineCap = 120;
const lintedSpecDocuments = [
  "requirements.md",
  "research.md",
  "solution.md",
  "implementation-notes.md",
  "review.md",
  "web-research.md",
];
const gateMarkers = ["OPEN", "DECIDED", "VERDICT", "NEEDS-WEB"];

// Format 2: list bullets, numbering, blockquotes and emphasis in front of a marker are read
// through. Under format 1 `- OPEN: …` was a question to the human and plain prose to the gate,
// so the run carried on past it — a gate must fail closed on the shape models write by habit.
const markerDecorationSource = "(?:(?:[-*+>]|\\d+[.)])\\s+)*[*_`]*";
const markerDecorationPattern = new RegExp(`^${markerDecorationSource}`);

function markerLinePattern(marker: string): RegExp {
  const markerWord = marker.endsWith(":") ? marker.slice(0, -1) : marker;
  return new RegExp(`^${markerDecorationSource}${markerWord}(?:-\\d+)?[*_\`]*:`);
}

const decidedLinePattern = markerLinePattern("DECIDED:");

export function extractMarkerLines(documentText: string, marker: string): string[] {
  const linePattern = markerLinePattern(marker);
  return documentText.split("\n").filter((line) => linePattern.test(line.trimStart()));
}

// An OPEN: (or NEEDS-WEB:) marker counts as resolved when its question block
// is answered by a DECIDED: line — answering directly under the question is
// the resolution convention taught by the spec-authoring skill. Questions may
// wrap across lines: the block extends through continuation lines until a
// blank line, heading, or another marker, and the DECIDED: must be the block's
// terminator or the first content after its trailing blank gap. A DECIDED:
// anywhere else in the document does not clear the gate.
export function extractUnresolvedMarkerLines(documentText: string, marker: string): string[] {
  const linePattern = markerLinePattern(marker);
  const documentLines = documentText.split("\n");
  const unresolvedQuestions: string[] = [];
  for (let lineIndex = 0; lineIndex < documentLines.length; lineIndex += 1) {
    if (!linePattern.test(documentLines[lineIndex].trimStart())) continue;
    let scanIndex = lineIndex + 1;
    while (
      scanIndex < documentLines.length &&
      documentLines[scanIndex].trim() !== "" &&
      !documentLines[scanIndex].trimStart().startsWith("#") &&
      !linePattern.test(documentLines[scanIndex].trimStart()) &&
      !decidedLinePattern.test(documentLines[scanIndex].trimStart())
    ) {
      scanIndex += 1;
    }
    while (scanIndex < documentLines.length && documentLines[scanIndex].trim() === "") {
      scanIndex += 1;
    }
    const resolvedByDecidedLine =
      scanIndex < documentLines.length && decidedLinePattern.test(documentLines[scanIndex].trimStart());
    if (!resolvedByDecidedLine) unresolvedQuestions.push(documentLines[lineIndex].trim());
  }
  return unresolvedQuestions;
}

// Only a line that starts with the marker counts — leading markdown decoration
// tolerated — so a review quoting a verdict inside a finding cannot flip the gate.
// REQUEST_CHANGES wins when both appear.
const verdictLinePattern = /^[\s*_#>`-]*VERDICT(?:-\d+)?:\s*(APPROVE|REQUEST_CHANGES)\b/i;

function verdictLines(reviewDocument: string): string[] {
  return reviewDocument
    .split("\n")
    .map((line) => verdictLinePattern.exec(line)?.[1]?.toUpperCase())
    .filter((verdict): verdict is string => verdict !== undefined);
}

export function reviewVerdict(reviewDocument: string): "APPROVE" | "REQUEST_CHANGES" | "MISSING" {
  const verdicts = verdictLines(reviewDocument);
  if (verdicts.includes("REQUEST_CHANGES")) return "REQUEST_CHANGES";
  if (verdicts.includes("APPROVE")) return "APPROVE";
  return "MISSING";
}

export function parseSpecFormatVersion(documentText: string): number | undefined {
  const versionText = extractMarkerLines(documentText, "SPEC-FORMAT:")[0]?.replace(/^\s*SPEC-FORMAT:\s*/, "").trim();
  return versionText && /^\d+$/.test(versionText) ? Number(versionText) : undefined;
}

// The devpipe that wrote the documents, as a short commit; "unknown" when devpipe runs
// from an install without its git history.
export function devpipeCommit(): string {
  try {
    const devpipeRoot = fileURLToPath(new URL("..", import.meta.url));
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: devpipeRoot, stdio: "pipe" }).toString().trim();
  } catch {
    return "unknown";
  }
}

export function specFormatStampLines(): string {
  return `SPEC-FORMAT: ${specFormatVersion}\nDEVPIPE-COMMIT: ${devpipeCommit()}\n`;
}

export interface SpecFormatFinding {
  fileName: string;
  finding: string;
}

// A marker word opening a line without the `MARKER:` shape the gates parse — `DECIDED (date):`,
// `OPEN -` — is the drift the lint exists to catch: the human reads it as a decision, code does not.
function malformedMarkerFindings(documentText: string): string[] {
  const findings: string[] = [];
  for (const line of documentText.split("\n")) {
    const lineStart = line.trimStart();
    const undecoratedLineStart = lineStart.replace(markerDecorationPattern, "");
    const markerWord = gateMarkers.find((marker) => undecoratedLineStart.startsWith(marker));
    if (markerWord === undefined) continue;
    const afterMarker = undecoratedLineStart.slice(markerWord.length);
    if (/^[a-zA-Z]/.test(afterMarker)) continue;
    if (!markerLinePattern(markerWord).test(lineStart)) findings.push(`malformed marker line: ${lineStart.slice(0, 60)}`);
  }
  return findings;
}

function lintSpecDocument(fileName: string, documentText: string): string[] {
  const findings: string[] = [];
  const lineCount = documentText.split("\n").filter((line, index, lines) => index < lines.length - 1 || line !== "").length;
  if (lineCount > specDocumentLineCap) findings.push(`${lineCount} lines, cap is ${specDocumentLineCap}`);
  if (documentText.split("\n").some((line) => line.trimStart().startsWith("```"))) findings.push("contains a fenced code block");
  findings.push(...malformedMarkerFindings(documentText));
  if (fileName === "requirements.md" || fileName === "solution.md") {
    for (const openLine of extractUnresolvedMarkerLines(documentText, "OPEN:")) findings.push(`unresolved ${openLine.slice(0, 60)}`);
  }
  if (fileName === "review.md") {
    const verdictCount = verdictLines(documentText).length;
    if (verdictCount === 0) findings.push("no VERDICT: line");
    if (verdictCount > 1) findings.push(`${verdictCount} VERDICT: lines`);
  }
  return findings;
}

// Mechanical checks only — the rules the spec-authoring skill states as rules and the
// shapes the gates parse. Judgement about content stays with the reviewer.
export function lintSpecFolder(specDirectory: string): SpecFormatFinding[] {
  const findings: SpecFormatFinding[] = [];
  if (!existsSync(join(specDirectory, "requirements.md"))) findings.push({ fileName: "requirements.md", finding: "missing" });
  for (const fileName of lintedSpecDocuments) {
    const documentPath = join(specDirectory, fileName);
    if (!existsSync(documentPath)) continue;
    for (const finding of lintSpecDocument(fileName, readFileSync(documentPath, "utf8"))) findings.push({ fileName, finding });
  }
  const mergeRequestPath = join(specDirectory, "merge-request.md");
  if (existsSync(mergeRequestPath) && !readFileSync(mergeRequestPath, "utf8").split("\n").some((line) => line.startsWith("# "))) {
    findings.push({ fileName: "merge-request.md", finding: "no '# ' title line" });
  }
  return findings;
}

// Every document lintSpecFolder reads, merge-request.md included. A content snapshot rather
// than the spec repo's history attributes files to a stage: a failed checkpoint commit or an
// uncommitted in-session human edit would hide a change from a git diff.
const snapshottedSpecDocuments = [...lintedSpecDocuments, "merge-request.md"];

export type SpecDocumentSnapshot = Map<string, string | undefined>;

export function snapshotSpecDocuments(specDirectory: string): SpecDocumentSnapshot {
  const snapshot: SpecDocumentSnapshot = new Map();
  for (const fileName of snapshottedSpecDocuments) {
    const documentPath = join(specDirectory, fileName);
    snapshot.set(fileName, existsSync(documentPath) ? readFileSync(documentPath, "utf8") : undefined);
  }
  return snapshot;
}

export function changedSpecDocuments(snapshotBefore: SpecDocumentSnapshot, specDirectory: string): string[] {
  const snapshotAfter = snapshotSpecDocuments(specDirectory);
  return snapshottedSpecDocuments.filter((fileName) => snapshotBefore.get(fileName) !== snapshotAfter.get(fileName));
}

export function formatSpecFormatFinding(specFormatFinding: SpecFormatFinding): string {
  return `${specFormatFinding.fileName} — ${specFormatFinding.finding}`;
}
