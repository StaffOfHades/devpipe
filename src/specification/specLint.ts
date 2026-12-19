import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { documentLineCount, specDocumentLineCap } from "./specFormat.js";
import {
  requirementsFileName,
  researchFileName,
  webResearchFileName,
  solutionFileName,
  tddPlanFileName,
  implementationNotesFileName,
  reviewFileName,
  mergeRequestFileName,
  reviewMapFileNames,
  observationsFileName,
} from "./specFileNames.js";
import {
  lintFindingExcerptCharacterCap,
  markerLinePattern,
  extractUnresolvedMarkerLines,
  startsWrappedLine,
  verdictLines,
  markerWordOpening,
  markerWordTitlesSection,
  carriesSecondGateMarker,
  invalidVerdictLines,
  unreadVerdict,
} from "./specMarkers.js";

const lintedSpecDocuments = [
  requirementsFileName,
  researchFileName,
  solutionFileName,
  tddPlanFileName,
  implementationNotesFileName,
  reviewFileName,
  webResearchFileName,
  observationsFileName,
  ...reviewMapFileNames,
];
export interface SpecFormatFinding {
  fileName: string;
  finding: string;
}

// A marker word opening a line without the `MARKER:` shape the gates parse — `DECIDED (date):`,
// `OPEN -` — is the drift the lint exists to catch: the human reads it as a decision, code does not.
// One opening a wrapped sentence is named as that instead, well-formed or not.
function malformedMarkerFindings(documentText: string, linesReportedByTheirOwnCheck: string[]): string[] {
  const findings: string[] = [];
  const documentLines = documentText.split("\n");
  for (const [lineIndex, line] of documentLines.entries()) {
    const lineStart = line.trimStart();
    const markerWord = markerWordOpening(line);
    if (markerWord === undefined || markerWordTitlesSection(line)) continue;
    if (startsWrappedLine(documentLines, lineIndex)) {
      findings.push(`line ${lineIndex + 1} starts with ${markerWord} inside a wrapped sentence: ${lineStart.slice(0, lintFindingExcerptCharacterCap)}`);
    } else if (!markerLinePattern(markerWord).test(lineStart)) {
      findings.push(`malformed marker line: ${lineStart.slice(0, lintFindingExcerptCharacterCap)}`);
    } else if (carriesSecondGateMarker(line) && !linesReportedByTheirOwnCheck.includes(line.trim())) {
      findings.push(`two markers on one line: ${lineStart.slice(0, lintFindingExcerptCharacterCap)}`);
    }
  }
  return findings;
}

function lintSpecDocument(fileName: string, documentText: string): string[] {
  const findings: string[] = [];
  const lineCount = documentLineCount(documentText);
  if (lineCount > specDocumentLineCap) findings.push(`${lineCount} lines, cap is ${specDocumentLineCap}`);
  if (documentText.split("\n").some((line) => line.trimStart().startsWith("```"))) findings.push("contains a fenced code block");
  const unreadReviewVerdict = fileName === reviewFileName ? unreadVerdict(documentText) : undefined;
  const unreadVerdictLineTexts = (unreadReviewVerdict?.lines ?? []).map((unreadLine) => unreadLine.text);
  findings.push(...malformedMarkerFindings(documentText, unreadVerdictLineTexts));
  if (fileName === requirementsFileName || fileName === solutionFileName || fileName === tddPlanFileName) {
    for (const openLine of extractUnresolvedMarkerLines(documentText, "OPEN:")) findings.push(`unresolved ${openLine.slice(0, lintFindingExcerptCharacterCap)}`);
  }
  if (fileName === reviewFileName) {
    const invalidLines = invalidVerdictLines(documentText);
    for (const invalidLine of invalidLines) findings.push(`VERDICT: line names both verdicts or a second marker: ${invalidLine.slice(0, lintFindingExcerptCharacterCap)}`);
    const verdictCount = verdictLines(documentText).length + invalidLines.length;
    const heldBackLines = verdictCount === 0 ? unreadVerdictLineTexts : [];
    for (const heldBackLine of heldBackLines) findings.push(`VERDICT: line not read as a verdict: ${heldBackLine.slice(0, lintFindingExcerptCharacterCap)}`);
    if (verdictCount === 0 && heldBackLines.length === 0) findings.push("no VERDICT: line");
    if (verdictCount > 1) findings.push(`${verdictCount} VERDICT: lines`);
  }
  return findings;
}

// Mechanical checks only — the rules the spec-authoring skill states as rules and the
// shapes the gates parse. Judgement about content stays with the reviewer.
export function lintSpecFolder(specDirectory: string): SpecFormatFinding[] {
  const findings: SpecFormatFinding[] = [];
  if (!existsSync(join(specDirectory, requirementsFileName))) findings.push({ fileName: requirementsFileName, finding: "missing" });
  for (const fileName of lintedSpecDocuments) {
    const documentPath = join(specDirectory, fileName);
    if (!existsSync(documentPath)) continue;
    for (const finding of lintSpecDocument(fileName, readFileSync(documentPath, "utf8"))) findings.push({ fileName, finding });
  }
  const mergeRequestPath = join(specDirectory, mergeRequestFileName);
  if (existsSync(mergeRequestPath) && !readFileSync(mergeRequestPath, "utf8").split("\n").some((line) => line.startsWith("# "))) {
    findings.push({ fileName: mergeRequestFileName, finding: "no '# ' title line" });
  }
  return findings;
}

// Every document lintSpecFolder reads, merge-request.md included. A content snapshot rather
// than the spec repo's history attributes files to a stage: a failed checkpoint commit or an
// uncommitted in-session human edit would hide a change from a git diff.
const snapshottedSpecDocuments = [...lintedSpecDocuments, mergeRequestFileName];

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
