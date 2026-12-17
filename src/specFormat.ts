import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Bump when the spec-authoring skill's mechanical rules or a marker line's shape change:
// archived runs carry the version they were written under, so a later reader can adapt
// instead of guessing (specs/0019). The archive itself is never rewritten.
export const specFormatVersion = 3;

export const specDocumentLineCap = 160;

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
export const reviewTierOneEntryCap = 4;

// Not exempt from the lint as an append-only log (specs/0028): its cap finding is print-only too.
export const observationsFileName = "observations.md";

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
const gateMarkers = ["OPEN", "DECIDED", "VERDICT", "NEEDS-WEB"] as const;

// A marker as the parsers take it: a gate marker or a stamp line's, with its colon.
export type SpecMarker = `${(typeof gateMarkers)[number] | "SPEC-FORMAT" | "BASE-COMMIT"}:`;

// Console and lint lines quote a marker line's start, never the whole line.
const haltDetailExcerptCharacterCap = 160;
const lintFindingExcerptCharacterCap = 60;

// Format 2: list bullets, numbering, blockquotes and emphasis in front of a marker are read
// through. Under format 1 `- OPEN: …` was a question to the human and plain prose to the gate,
// so the run carried on past it — a gate must fail closed on the shape models write by habit.
const markerDecorationSource = "(?:(?:[-*+>]|\\d+[.)])\\s+)*[*_`]*";
const markerDecorationPattern = new RegExp(`^${markerDecorationSource}`);

function markerLinePattern(marker: SpecMarker | (typeof gateMarkers)[number]): RegExp {
  const markerWord = marker.endsWith(":") ? marker.slice(0, -1) : marker;
  return new RegExp(`^${markerDecorationSource}${markerWord}(?:-\\d+)?[*_\`]*:`);
}

const decidedLinePattern = markerLinePattern("DECIDED:");

export function extractMarkerLines(documentText: string, marker: SpecMarker): string[] {
  const linePattern = markerLinePattern(marker);
  return documentText.split("\n").filter((line) => linePattern.test(line.trimStart()));
}

export interface UnresolvedMarkerLine {
  lineNumber: number;
  text: string;
  startsWrappedLine: boolean;
}

// An OPEN: (or NEEDS-WEB:) marker counts as resolved when its question block
// is answered by a DECIDED: line — answering directly under the question is
// the resolution convention taught by the spec-authoring skill. Questions may
// wrap across lines: the block extends through continuation lines until a
// blank line, heading, or another marker, and the DECIDED: must be the block's
// terminator or the first content after its trailing blank gap. A DECIDED:
// anywhere else in the document does not clear the gate.
export function locateUnresolvedMarkerLines(documentText: string, marker: SpecMarker): UnresolvedMarkerLine[] {
  const linePattern = markerLinePattern(marker);
  const documentLines = documentText.split("\n");
  const unresolvedQuestions: UnresolvedMarkerLine[] = [];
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
    if (!resolvedByDecidedLine) {
      unresolvedQuestions.push({
        lineNumber: lineIndex + 1,
        text: documentLines[lineIndex].trim(),
        startsWrappedLine: startsWrappedLine(documentLines, lineIndex),
      });
    }
  }
  return unresolvedQuestions;
}

export function extractUnresolvedMarkerLines(documentText: string, marker: SpecMarker): string[] {
  return locateUnresolvedMarkerLines(documentText, marker).map((unresolvedLine) => unresolvedLine.text);
}

// Hard-wrapped prose can put a marker word at a line start — `…blocks approval when the\nOPEN:
// in plan.md stays…` — and the gate, reading line starts, sees a question nobody asked. The
// gate keeps counting it (a heuristic that skipped it could skip a real one); this only names
// the likely cause. A wrap is a bare marker (no bullet or emphasis: those are deliberate)
// right under a prose line that stops mid-sentence. Three shapes look like that and are not:
// a line that is a whole verdict; a marker at or left of the list item above it, which starts
// a new block (indented under the item it would be the item's own wrap); and a marker in a
// block another marker opens — a DECIDED: under its question, however many lines the question
// ran to and whether or not it ends in punctuation.
function startsWrappedLine(documentLines: string[], lineIndex: number): boolean {
  const line = documentLines[lineIndex];
  if (markerDecorationPattern.exec(line.trimStart())?.[0] !== "") return false;
  if (wholeVerdictLinePattern.test(line.trim())) return false;
  const previousLine = documentLines[lineIndex - 1] ?? "";
  const previousLineText = previousLine.trim();
  if (previousLineText === "" || previousLineText.startsWith("#") || previousLineText.startsWith("|")) return false;
  if (listItemPattern.test(previousLineText) && leadingWhitespaceLength(line) <= leadingWhitespaceLength(previousLine)) return false;
  for (let blockLineIndex = lineIndex - 1; blockLineIndex >= 0; blockLineIndex -= 1) {
    const blockLine = documentLines[blockLineIndex].trim();
    if (blockLine === "" || blockLine.startsWith("#")) break;
    if (markerWordOpening(blockLine) !== undefined) return false;
  }
  return !/[.?!:;]["'`*_)]*$/.test(previousLineText);
}

const wholeVerdictLinePattern = /^VERDICT(?:-\d+)?:\s*(?:APPROVE|REQUEST_CHANGES)\W*$/i;

function leadingWhitespaceLength(line: string): number {
  return line.length - line.trimStart().length;
}

export const wrappedMarkerHint =
  "↳ looks like a wrapped sentence, not a question: reword or join it so the line does not start with the marker";

export function formatUnresolvedMarkerLines(fileName: string, documentText: string, marker: SpecMarker): string[] {
  return locateUnresolvedMarkerLines(documentText, marker).flatMap((unresolvedLine) => [
    `${fileName}:${unresolvedLine.lineNumber}  ${unresolvedLine.text.slice(0, haltDetailExcerptCharacterCap)}`,
    ...(unresolvedLine.startsWrappedLine ? [`  ${wrappedMarkerHint}`] : []),
  ]);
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

export type ReviewVerdict = "APPROVE" | "REQUEST_CHANGES";

export function reviewVerdict(reviewDocument: string): ReviewVerdict | "MISSING" {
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

// The gate marker word a line opens with, decoration read through; `OPENING` and `DECIDEDLY`
// are words, not markers.
function markerWordOpening(line: string): (typeof gateMarkers)[number] | undefined {
  const undecoratedLineStart = line.trimStart().replace(markerDecorationPattern, "");
  const markerWord = gateMarkers.find((marker) => undecoratedLineStart.startsWith(marker));
  if (markerWord === undefined || /^[a-zA-Z]/.test(undecoratedLineStart.slice(markerWord.length))) return undefined;
  return markerWord;
}

// A marker word opening a line without the `MARKER:` shape the gates parse — `DECIDED (date):`,
// `OPEN -` — is the drift the lint exists to catch: the human reads it as a decision, code does not.
// One opening a wrapped sentence is named as that instead, well-formed or not.
function malformedMarkerFindings(documentText: string): string[] {
  const findings: string[] = [];
  const documentLines = documentText.split("\n");
  for (const [lineIndex, line] of documentLines.entries()) {
    const lineStart = line.trimStart();
    const markerWord = markerWordOpening(line);
    if (markerWord === undefined) continue;
    if (startsWrappedLine(documentLines, lineIndex)) {
      findings.push(`line ${lineIndex + 1} starts with ${markerWord} inside a wrapped sentence: ${lineStart.slice(0, lintFindingExcerptCharacterCap)}`);
    } else if (!markerLinePattern(markerWord).test(lineStart)) {
      findings.push(`malformed marker line: ${lineStart.slice(0, lintFindingExcerptCharacterCap)}`);
    }
  }
  return findings;
}

// A trailing newline does not open another line.
function documentLineCount(documentText: string): number {
  return documentText.split("\n").filter((line, index, lines) => index < lines.length - 1 || line !== "").length;
}

function lintSpecDocument(fileName: string, documentText: string): string[] {
  const findings: string[] = [];
  const lineCount = documentLineCount(documentText);
  if (lineCount > specDocumentLineCap) findings.push(`${lineCount} lines, cap is ${specDocumentLineCap}`);
  if (documentText.split("\n").some((line) => line.trimStart().startsWith("```"))) findings.push("contains a fenced code block");
  findings.push(...malformedMarkerFindings(documentText));
  if (fileName === requirementsFileName || fileName === solutionFileName || fileName === tddPlanFileName) {
    for (const openLine of extractUnresolvedMarkerLines(documentText, "OPEN:")) findings.push(`unresolved ${openLine.slice(0, lintFindingExcerptCharacterCap)}`);
  }
  if (fileName === reviewFileName) {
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

export interface ReviewMapEntry {
  // Undefined when the entry names no backticked path; it still counts toward the tier 1 cap.
  path: string | undefined;
  lineRange: string | undefined;
}

const listItemPattern = /^( *)([-*+]|\d{1,9}[.)])([ \t]+)\S/;
const thematicBreakPattern = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const blockquotePrefixPattern = /^(?: {0,3}>[ \t]?)+/;
const tableDelimiterRowPattern = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

// Markdown tabs advance to the next multiple of four columns, not by four.
function columnAfterWhitespace(startColumn: number, whitespace: string): number {
  let column = startColumn;
  for (const whitespaceCharacter of whitespace) column = whitespaceCharacter === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

// A document with no list at all is read line by line: every line carrying a backticked token
// is an entry, which covers table data rows and one heading per entry. The backtick is the
// signal because failing closed on any text would halt a clean run whose empty tier 1 says
// "None." in prose. A table's header row (the line above its delimiter row) is never data.
function entryLinesOfDocumentWithoutList(documentLines: string[]): string[] {
  return documentLines.filter((line, lineIndex) => {
    if (!line.includes("`")) return false;
    const followingLine = documentLines[lineIndex + 1] ?? "";
    return !(followingLine.includes("|") && tableDelimiterRowPattern.test(followingLine));
  });
}

interface ReviewMapListItem {
  text: string;
  contentColumn: number;
  nestedItems: ReviewMapListItem[];
}

// List items in any style a model writes by habit — `-`, `*`, `+`, `1.`, `1)`, a tab after the
// bullet, the whole list indented — because the tier 1 cap is a gate and must not fail open on
// the style the prompt did not ask for. Nesting follows markdown: an item indented to the
// content column of an open item is nested in it. A blank line closes nothing, so a nested item
// after a gap stays nested; any line less indented than an item's content closes that item,
// which errs toward counting the next item. A thematic break (`* * *`) is not an item.
function topLevelListItems(documentLines: string[]): ReviewMapListItem[] {
  const topLevelItems: ReviewMapListItem[] = [];
  const openItems: ReviewMapListItem[] = [];
  for (const line of documentLines) {
    if (line.trim() === "") continue;
    const indentation = line.length - line.trimStart().length;
    while (openItems.length > 0 && indentation < openItems[openItems.length - 1].contentColumn) openItems.pop();
    const listItemMatch = thematicBreakPattern.test(line) ? null : listItemPattern.exec(line);
    if (listItemMatch === null) continue;
    const [matchedThroughFirstCharacter, bulletIndentation, bulletMarker, bulletGap] = listItemMatch;
    const listItem: ReviewMapListItem = {
      text: line.slice(matchedThroughFirstCharacter.length - 1),
      contentColumn: columnAfterWhitespace(bulletIndentation.length + bulletMarker.length, bulletGap),
      nestedItems: [],
    };
    (openItems[openItems.length - 1]?.nestedItems ?? topLevelItems).push(listItem);
    openItems.push(listItem);
  }
  return topLevelItems;
}

const pathlessReviewMapEntry: ReviewMapEntry = { path: undefined, lineRange: undefined };

// The placement is the first backticked token on the line, `path` or `path:start-end`.
function reviewMapEntryOfLine(entryLine: string): ReviewMapEntry {
  const backtickedToken = /`([^`]+)`/.exec(entryLine)?.[1]?.trim();
  if (backtickedToken === undefined) return pathlessReviewMapEntry;
  const rangeMatch = /^(.+?):(\d+(?:-\d+)?)$/.exec(backtickedToken);
  const rawPath = rangeMatch ? rangeMatch[1] : backtickedToken;
  return { path: rawPath.replace(/^\.\//, ""), lineRange: rangeMatch?.[2] };
}

const leadingBacktickedLineRangePattern = /^`\s*(:?L?)(\d+)(?:\s*-\s*L?(\d+))?\s*`/;

// A lone number is a line only where the caller says so: under an entry with its own text it
// is as likely a quoted value ("`5` retries by default"), so there a range needs a `:` or `L`
// prefix or a span.
function leadingBacktickedLineRange(itemText: string, loneNumberIsLine: boolean): string | undefined {
  const rangeMatch = leadingBacktickedLineRangePattern.exec(itemText);
  if (rangeMatch === null) return undefined;
  const [, linePrefix, startLine, endLine] = rangeMatch;
  if (linePrefix === "" && endLine === undefined && !loneNumberIsLine) return undefined;
  return endLine === undefined ? startLine : `${startLine}-${endLine}`;
}

// An entry of a file stays an entry beside the items nested in it that open with a backticked
// line range: each is a further entry of that file, and the entry may carry a question of its
// own. Its other nested items are sub-detail ("why: `x`") and count nothing.
function entryBesideItsNestedRanges(entryOfFile: ReviewMapEntry, nestedItems: ReviewMapListItem[]): ReviewMapEntry[] {
  const entriesOfNestedRanges = nestedItems.flatMap((nestedItem) => {
    const lineRange = leadingBacktickedLineRange(nestedItem.text, false);
    return lineRange === undefined ? [] : [{ path: entryOfFile.path, lineRange }];
  });
  return [entryOfFile, ...entriesOfNestedRanges];
}

// The entries are the outermost items that carry a backticked token. An item with none is a
// group heading ("- Security boundary") when items nested in it carry one, at any depth: they
// are counted in its place, or a tier 1 grouped by kind would pass the cap with any number of
// entries. A bare file heading (the path, with or without a range, and nothing else but
// punctuation) asks no question of its own, so every item nested directly in it is one entry
// of that file in its place — whether it opens with a backticked range or is a question in
// prose, or four files grouped this way would hold any number of questions under the cap. Such
// an entry takes its own leading range when one parses, the heading's otherwise. A heading's
// own range is a place to read too: it stays an entry unless a nested item without a range
// takes it over. Empty when nothing in the item carries a token.
function backtickedEntriesOfListItem(listItem: ReviewMapListItem): ReviewMapEntry[] {
  const entryOfItem = reviewMapEntryOfLine(listItem.text);
  if (entryOfItem.path === undefined) return listItem.nestedItems.flatMap(backtickedEntriesOfListItem);
  const itemIsBareFileHeading = !/[\p{L}\p{N}]/u.test(listItem.text.replace(/`[^`]+`/, ""));
  if (!itemIsBareFileHeading || listItem.nestedItems.length === 0) {
    return entryBesideItsNestedRanges(entryOfItem, listItem.nestedItems);
  }
  const ownRangeOfNestedItems = listItem.nestedItems.map((nestedItem) => leadingBacktickedLineRange(nestedItem.text, true));
  const headingRangeIsLeftWithoutEntry = entryOfItem.lineRange !== undefined && !ownRangeOfNestedItems.includes(undefined);
  return [
    ...(headingRangeIsLeftWithoutEntry ? [entryOfItem] : []),
    ...listItem.nestedItems.flatMap((nestedItem, nestedItemIndex) =>
      entryBesideItsNestedRanges(
        { path: entryOfItem.path, lineRange: ownRangeOfNestedItems[nestedItemIndex] ?? entryOfItem.lineRange },
        nestedItem.nestedItems,
      ),
    ),
  ];
}

// A top-level item with no backticked token anywhere in it is still one entry: a finding
// written without a path counts toward the tier 1 cap. Only a document with no list item at
// all falls back to its backticked lines.
export function parseReviewMapEntries(tierDocument: string): ReviewMapEntry[] {
  const documentLines = tierDocument
    .split(/\r?\n/)
    .map((rawLine) =>
      rawLine
        .replace(blockquotePrefixPattern, "")
        .replace(/^[ \t]+/, (leadingWhitespace) => " ".repeat(columnAfterWhitespace(0, leadingWhitespace))),
    );
  const topLevelItems = topLevelListItems(documentLines);
  if (topLevelItems.length === 0) return entryLinesOfDocumentWithoutList(documentLines).map(reviewMapEntryOfLine);
  return topLevelItems.flatMap((topLevelItem) => {
    const backtickedEntries = backtickedEntriesOfListItem(topLevelItem);
    return backtickedEntries.length > 0 ? backtickedEntries : [pathlessReviewMapEntry];
  });
}

export interface ReviewMapFindings {
  missingMapFiles: string[];
  unplacedPaths: string[];
  pathsInSeveralTiersWithoutRanges: string[];
}

// Print-only (AC3), never a gate, and run only at review stage end — never by lintSpecFolder,
// so archived reviews written before the map existed are never reported.
export function reviewMapFindings(changedPaths: string[], specDirectory: string): ReviewMapFindings {
  const missingMapFiles = reviewMapFileNames.filter((fileName) => !existsSync(join(specDirectory, fileName)));
  const tiersByPath = new Map<string, Set<string>>();
  const pathsWithUnrangedEntry = new Set<string>();
  for (const tierFileName of reviewTierFileNames) {
    const tierPath = join(specDirectory, tierFileName);
    if (!existsSync(tierPath)) continue;
    for (const entry of parseReviewMapEntries(readFileSync(tierPath, "utf8"))) {
      if (entry.path === undefined) continue;
      if (!tiersByPath.has(entry.path)) tiersByPath.set(entry.path, new Set());
      tiersByPath.get(entry.path)!.add(tierFileName);
      if (entry.lineRange === undefined) pathsWithUnrangedEntry.add(entry.path);
    }
  }
  return {
    missingMapFiles,
    unplacedPaths: changedPaths.filter((changedPath) => !tiersByPath.has(changedPath)),
    pathsInSeveralTiersWithoutRanges: [...tiersByPath.entries()]
      .filter(([placedPath, tierFileNames]) => tierFileNames.size > 1 && pathsWithUnrangedEntry.has(placedPath))
      .map(([placedPath]) => placedPath),
  };
}

// The AC8 conditions: each asks the human for next steps. Only a missing tier 1 file needs a
// new review — the cap cannot be checked without it; the others are judged on the map as written.
export interface ReviewMapHaltCondition {
  haltReason: string;
  detailLines: string[];
  reviewMustRerun: boolean;
}

export function reviewMapHaltCondition(specDirectory: string): ReviewMapHaltCondition | undefined {
  const tierOnePath = join(specDirectory, reviewTierOneFileName);
  if (!existsSync(tierOnePath)) {
    return {
      haltReason: `${reviewTierOneFileName} is missing`,
      detailLines: ["The tier 1 cap cannot be checked without it; rerun the review."],
      reviewMustRerun: true,
    };
  }
  const conditions: string[] = [];
  const detailLines: string[] = [];
  const tierOneEntryCount = parseReviewMapEntries(readFileSync(tierOnePath, "utf8")).length;
  if (tierOneEntryCount > reviewTierOneEntryCap) {
    conditions.push(`tier 1 has ${tierOneEntryCount} entries, cap is ${reviewTierOneEntryCap}`);
    detailLines.push("More must-review areas than one careful reading holds — consider splitting the MR.");
  }
  const oversizedMapFiles = reviewMapFileNames
    .map((fileName) => ({ fileName, mapFilePath: join(specDirectory, fileName) }))
    .filter(({ mapFilePath }) => existsSync(mapFilePath))
    .map(({ fileName, mapFilePath }) => ({ fileName, lineCount: documentLineCount(readFileSync(mapFilePath, "utf8")) }))
    .filter(({ lineCount }) => lineCount > specDocumentLineCap);
  for (const { fileName, lineCount } of oversizedMapFiles) {
    conditions.push(`${fileName} has ${lineCount} lines, cap is ${specDocumentLineCap}`);
  }
  if (oversizedMapFiles.length > 0) {
    detailLines.push("An oversized map no longer directs reading time — trim or regroup it by hand.");
  }
  if (conditions.length === 0) return undefined;
  return { haltReason: conditions.join("; "), detailLines, reviewMustRerun: false };
}
