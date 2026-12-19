const gateMarkers = ["OPEN", "DECIDED", "VERDICT", "NEEDS-WEB"] as const;

// A marker as the parsers take it: a gate marker or a stamp line's, with its colon.
export type SpecMarker = `${(typeof gateMarkers)[number] | "SPEC-FORMAT" | "BASE-COMMIT"}:`;

// Console and lint lines quote a marker line's start, never the whole line.
const haltDetailExcerptCharacterCap = 160;
export const lintFindingExcerptCharacterCap = 60;

// Format 2: list bullets, numbering, blockquotes and emphasis in front of a marker are read
// through. Under format 1 `- OPEN: …` was a question to the human and plain prose to the gate,
// so the run carried on past it — a gate must fail closed on the shape models write by habit.
// Format 4 adds heading hashes and task-list checkboxes: `### OPEN: …` and `- [ ] OPEN: …`
// passed both the gate and the lint. A ticked box is still a question until a DECIDED: answers it.
const markerDecorationItemSource = "(?:(?:[-*+>]|\\d+[.)]|#{1,6}|\\[[ xX]\\])\\s+)";

// A heading whose title opens with a code-spanned marker (a section named after the `OPEN:`
// lines it discusses) is a title about the marker: no question, no web request, no lint finding.
// Without a heading the code span is still read through, as it was before headings were.
const headingTitledByCodeSpanSource = `(?!${markerDecorationItemSource}*#{1,6}\\s+${markerDecorationItemSource}*[*_]*\`)`;
const markerDecorationSource = `${headingTitledByCodeSpanSource}${markerDecorationItemSource}*[*_\`]*`;
const markerDecorationPattern = new RegExp(`^${markerDecorationSource}`);

// DECIDED: is the one marker that lets a run through, so it is read through less: a heading
// (`## DECIDED: solution robust` titles a section, it answers nothing) and an unticked box
// (`- [ ] DECIDED: postgres or sqlite`, a decision still pending) are not decisions.
const decisionDecorationSource = "(?:(?:[-*+>]|\\d+[.)]|\\[[xX]\\])\\s+)*[*_`]*";

const markerColonSource = "(?:-\\d+)?[*_`]*:";

export function markerLinePattern(marker: SpecMarker | (typeof gateMarkers)[number]): RegExp {
  const markerWord = marker.endsWith(":") ? marker.slice(0, -1) : marker;
  const decorationSource = markerWord === "DECIDED" ? decisionDecorationSource : markerDecorationSource;
  return new RegExp(`^${decorationSource}${markerWord}${markerColonSource}`);
}

const anyGateMarkerWithColonPattern = new RegExp(`^${markerDecorationSource}(?:${gateMarkers.join("|")})${markerColonSource}`);

// `## OPEN questions`, `## VERDICT`: a section title that happens to open with a marker word.
// With no colon it was never meant as a marker, so the lint and the wrap hint leave it alone.
export function markerWordTitlesSection(line: string): boolean {
  const lineStart = line.trimStart();
  return (
    readsAsHeading(lineStart) && markerWordOpening(lineStart) !== undefined && !anyGateMarkerWithColonPattern.test(lineStart)
  );
}

function readsAsHeading(lineStart: string): boolean {
  return lineStart.startsWith("#") || (markerDecorationPattern.exec(lineStart)?.[0] ?? "").includes("#");
}

// A quoted line is read as the line inside the quote: `>` alone is a blank line, `> ## Next` a heading.
function withoutBlockquoteMarkers(line: string): string {
  return line.trimStart().replace(/^(?:>\s*)+/, "");
}

const decidedLinePattern = markerLinePattern("DECIDED:");

// One gate marker to a line. `OPEN: which db? DECIDED: postgres` and `DECIDED: postgres — OPEN:
// which version?` each say two things to a gate that reads one, so the line is invalid: the
// question stays open whatever follows it, the decision decides nothing, the verdict is none.
// A marker named inside a code span is a mention (this repository's own specs discuss markers).
const laterGateMarkerPattern = new RegExp(`(?:^|[^A-Za-z0-9-])(?:${gateMarkers.join("|")})${markerColonSource}`);

// The opening marker may sit in a code span of its own (`OPEN:` with the colon inside): the
// text up to that span's closing backtick is the marker line's own, read like the marker, and
// only the spans after it are mentions. Pairing backticks from the marker's end instead would
// read every later span inside out.
function namesGateMarkerOutsideCodeSpans(textAfterOpeningMarker: string, opensInsideCodeSpan: boolean): boolean {
  const textFromOutsideAnySpan = opensInsideCodeSpan ? textAfterOpeningMarker.replace("`", " ") : textAfterOpeningMarker;
  return laterGateMarkerPattern.test(textFromOutsideAnySpan.replace(/`[^`]*`/g, ""));
}

function leavesCodeSpanOpen(text: string): boolean {
  return (text.split("`").length - 1) % 2 === 1;
}

export function carriesSecondGateMarker(line: string): boolean {
  const lineStart = line.trimStart();
  const openingMarker = anyGateMarkerWithColonPattern.exec(lineStart)?.[0];
  if (openingMarker === undefined) return false;
  return namesGateMarkerOutsideCodeSpans(lineStart.slice(openingMarker.length), leavesCodeSpanOpen(openingMarker));
}

export const secondMarkerHint = "↳ two markers on one line, here or in its DECIDED: line: give each marker its own line";

function isDecisionLine(lineStart: string): boolean {
  return decidedLinePattern.test(lineStart) && !carriesSecondGateMarker(lineStart);
}

export function extractMarkerLines(documentText: string, marker: SpecMarker): string[] {
  const linePattern = markerLinePattern(marker);
  const markerLines = documentText.split("\n").filter((line) => linePattern.test(line.trimStart()));
  return marker === "DECIDED:" ? markerLines.filter((line) => !carriesSecondGateMarker(line)) : markerLines;
}

export interface UnresolvedMarkerLine {
  lineNumber: number;
  text: string;
  startsWrappedLine: boolean;
  carriesSecondMarker: boolean;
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
      withoutBlockquoteMarkers(documentLines[scanIndex]) !== "" &&
      !withoutBlockquoteMarkers(documentLines[scanIndex]).startsWith("#") &&
      !linePattern.test(documentLines[scanIndex].trimStart()) &&
      !decidedLinePattern.test(documentLines[scanIndex].trimStart())
    ) {
      scanIndex += 1;
    }
    while (scanIndex < documentLines.length && withoutBlockquoteMarkers(documentLines[scanIndex]) === "") {
      scanIndex += 1;
    }
    const candidateLine = documentLines[scanIndex]?.trimStart() ?? "";
    const carriesSecondMarker = carriesSecondGateMarker(documentLines[lineIndex]);
    if (carriesSecondMarker || !isDecisionLine(candidateLine)) {
      unresolvedQuestions.push({
        lineNumber: lineIndex + 1,
        text: documentLines[lineIndex].trim(),
        startsWrappedLine: startsWrappedLine(documentLines, lineIndex),
        carriesSecondMarker: carriesSecondMarker || (decidedLinePattern.test(candidateLine) && carriesSecondGateMarker(candidateLine)),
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
export function startsWrappedLine(documentLines: string[], lineIndex: number): boolean {
  const line = documentLines[lineIndex];
  if (markerDecorationPattern.exec(line.trimStart())?.[0] !== "") return false;
  if (wholeVerdictLinePattern.test(line.trim())) return false;
  const previousLine = documentLines[lineIndex - 1] ?? "";
  const previousLineText = previousLine.trim();
  if (previousLineText === "" || previousLineText.startsWith("#") || previousLineText.startsWith("|")) return false;
  if (listItemPattern.test(previousLineText) && leadingWhitespaceLength(line) <= leadingWhitespaceLength(previousLine)) return false;
  for (let blockLineIndex = lineIndex - 1; blockLineIndex >= 0; blockLineIndex -= 1) {
    const blockLine = documentLines[blockLineIndex].trim();
    if (opensMarkerBlock(blockLine)) return false;
    if (blockLine === "" || readsAsHeading(blockLine)) break;
  }
  return !/[.?!:;]["'`*_)]*$/.test(previousLineText);
}

// A heading is a marker only when its own marker's pattern reads it: `## OPEN questions` has no
// colon and `## DECIDED: solution robust` is a title by the DECIDED: rule, so prose under either
// is not inside a marker's block.
function opensMarkerBlock(blockLine: string): boolean {
  const markerWord = markerWordOpening(blockLine);
  if (markerWord === undefined) return false;
  return !readsAsHeading(blockLine) || markerLinePattern(markerWord).test(blockLine);
}

const wholeVerdictLinePattern = /^VERDICT(?:-\d+)?[*_`]*:[\s*_`]*(?:APPROVE|REQUEST_CHANGES)[^\p{L}\p{N}]*$/iu;

function leadingWhitespaceLength(line: string): number {
  return line.length - line.trimStart().length;
}

export const wrappedMarkerHint =
  "↳ looks like a wrapped sentence, not a question: reword or join it so the line does not start with the marker";

export function formatUnresolvedMarkerLines(fileName: string, documentText: string, marker: SpecMarker): string[] {
  return locateUnresolvedMarkerLines(documentText, marker).flatMap((unresolvedLine) => [
    `${fileName}:${unresolvedLine.lineNumber}  ${unresolvedLine.text.slice(0, haltDetailExcerptCharacterCap)}`,
    ...(unresolvedLine.startsWrappedLine ? [`  ${wrappedMarkerHint}`] : []),
    ...(unresolvedLine.carriesSecondMarker ? [`  ${secondMarkerHint}`] : []),
  ]);
}

// Only a line that starts with the marker counts — leading markdown decoration
// tolerated — so a review quoting a verdict inside a finding cannot flip the gate.
// The decoration is every shape markerLinePattern reads through, plus emphasis on either side
// of the colon and around the verdict word: a line the lint calls well-formed must never read
// as no verdict, least of all beside a plain APPROVE line it should have outvoted.
// REQUEST_CHANGES wins when both appear. The verdict word may close emphasis (`_APPROVE_`) but
// not run on into another word: APPROVE_WITH_NITS is no verdict.
const verdictLinePattern =
  /^((?:[\s*_#>`+-]|\d+[.)]\s|\[[ xX]\]\s)*)VERDICT(?:-\d+)?([*_`]*:[\s*_`]*)(APPROVE|REQUEST_CHANGES)(?![\p{L}\p{N}]|_+[\p{L}\p{N}])(.*)/iu;

const listItemDecorationPattern = /(?:^|[\s>])(?:[-+*]|\d+[.)])\s/;
const codeSpanClosingTheLinePattern = /^[^`]*`[\s\p{P}]*$/u;
// Unicode classes, not \W: without them Cyrillic or CJK prose after the verdict word reads as
// punctuation and "1. VERDICT: APPROVE был ошибочным" approves.
const nothingButPunctuationPattern = /^[^\p{L}\p{N}]*$/u;

// The wider decoration also reaches lines that only talk about a verdict, so three shapes are
// held back. An unticked box (`- [ ] VERDICT: APPROVE`) is the option not chosen: no verdict.
// A list item and a code span still open at the verdict word are where a finding quotes one
// ("1. VERDICT: APPROVE was the wrong call", "`VERDICT: APPROVE` — see below"): the verdict
// word has to end the item, or the span the line. A line held back for that never approves,
// and when it names REQUEST_CHANGES it still counts as one — holding back may halt a run or
// cost a review round, never let one through.
// One line naming both verdicts ("VERDICT: APPROVE or REQUEST_CHANGES", the prompt's wording
// echoed; "APPROVE if …, else REQUEST_CHANGES") or carrying a second marker is invalid, and one
// invalid line makes the whole review read as no verdict: dropping it could leave a plain
// APPROVE standing beside it. The other verdict is matched in capitals after REQUEST_CHANGES,
// so "REQUEST_CHANGES — cannot approve yet" stays a verdict. The second marker is looked for
// after this pattern's own match: the verdict is read through more shapes (`Verdict:`, a bullet
// glued to the word) than the marker patterns are, and each of them has to be covered.
function readVerdictLine(line: string): ReviewVerdict | "INVALID" | "HELD_BACK" | undefined {
  const verdictMatch = verdictLinePattern.exec(line);
  if (verdictMatch === null) return undefined;
  const [, decoration, colonAndEmphasis, verdictWord, restOfLine] = verdictMatch;
  if (decoration.includes("[ ]")) return "HELD_BACK";
  const requestsChanges = verdictWord.toUpperCase() === "REQUEST_CHANGES";
  const namesTheOtherVerdict = requestsChanges ? otherApprovePattern.test(restOfLine) : /REQUEST_CHANGES/i.test(restOfLine);
  const codeSpanIsOpen = leavesCodeSpanOpen(decoration + colonAndEmphasis);
  if (namesTheOtherVerdict || namesGateMarkerOutsideCodeSpans(restOfLine, codeSpanIsOpen)) return "INVALID";
  if (requestsChanges) return "REQUEST_CHANGES";
  const readsAsQuotedInProse =
    (codeSpanIsOpen && !codeSpanClosingTheLinePattern.test(restOfLine)) ||
    (listItemDecorationPattern.test(decoration) && !nothingButPunctuationPattern.test(restOfLine));
  return readsAsQuotedInProse ? "HELD_BACK" : "APPROVE";
}

const otherApprovePattern = /(?<![A-Za-z0-9_])APPROVE(?![A-Za-z0-9]|_+[A-Za-z0-9])/;

export function verdictLines(reviewDocument: string): ReviewVerdict[] {
  return reviewDocument
    .split("\n")
    .map(readVerdictLine)
    .filter((verdict) => verdict === "APPROVE" || verdict === "REQUEST_CHANGES");
}

export interface UnreadVerdictLine {
  lineNumber: number;
  text: string;
}

function verdictLinesReadAs(reviewDocument: string, reading: "INVALID" | "HELD_BACK"): UnreadVerdictLine[] {
  return reviewDocument
    .split("\n")
    .map((line, lineIndex) => ({ lineNumber: lineIndex + 1, text: line.trim(), reading: readVerdictLine(line) }))
    .filter((verdictLine) => verdictLine.reading === reading)
    .map(({ lineNumber, text }) => ({ lineNumber, text }));
}

export function invalidVerdictLines(reviewDocument: string): string[] {
  return verdictLinesReadAs(reviewDocument, "INVALID").map((invalidLine) => invalidLine.text);
}

export interface UnreadVerdict {
  description: string;
  lines: UnreadVerdictLine[];
  hint: string;
}

export function formatUnreadVerdictLines(fileName: string, unreadReviewVerdict: UnreadVerdict): string[] {
  return unreadReviewVerdict.lines.map(
    (unreadLine) => `${fileName}:${unreadLine.lineNumber}  ${unreadLine.text.slice(0, haltDetailExcerptCharacterCap)}`,
  );
}

// Why a review that has a VERDICT line still reads as MISSING, for the halt, the lint and
// `devpipe review`: "no VERDICT line" beside a file that shows one sends the human looking in
// the wrong place. Held-back lines are named only when no line is invalid — beside a real
// verdict they are the finding quotes the guard exists for.
export function unreadVerdict(reviewDocument: string): UnreadVerdict | undefined {
  const invalidLines = verdictLinesReadAs(reviewDocument, "INVALID");
  if (invalidLines.length > 0) {
    return {
      description: "a VERDICT line naming both verdicts or a second marker",
      lines: invalidLines,
      hint: "↳ one verdict and one marker to the line: this line makes the whole review read as no verdict",
    };
  }
  if (verdictLines(reviewDocument).length > 0) return undefined;
  const heldBackLines = verdictLinesReadAs(reviewDocument, "HELD_BACK");
  if (heldBackLines.length === 0) return undefined;
  return {
    description: "a VERDICT line that is not read as a verdict",
    lines: heldBackLines,
    hint: "↳ an unticked box, or APPROVE followed by text in a list item or an open code span, is no verdict: put the verdict alone on its line",
  };
}

export type ReviewVerdict = "APPROVE" | "REQUEST_CHANGES";

export function reviewVerdict(reviewDocument: string): ReviewVerdict | "MISSING" {
  if (invalidVerdictLines(reviewDocument).length > 0) return "MISSING";
  const verdicts = verdictLines(reviewDocument);
  if (verdicts.includes("REQUEST_CHANGES")) return "REQUEST_CHANGES";
  if (verdicts.includes("APPROVE")) return "APPROVE";
  return "MISSING";
}

// The gate marker word a line opens with, decoration read through; `OPENING` and `DECIDEDLY`
// are words, not markers.
export function markerWordOpening(line: string): (typeof gateMarkers)[number] | undefined {
  const undecoratedLineStart = line.trimStart().replace(markerDecorationPattern, "");
  const markerWord = gateMarkers.find((marker) => undecoratedLineStart.startsWith(marker));
  if (markerWord === undefined || /^[a-zA-Z]/.test(undecoratedLineStart.slice(markerWord.length))) return undefined;
  return markerWord;
}

export const listItemPattern = /^( *)([-*+]|\d{1,9}[.)])([ \t]+)\S/;
