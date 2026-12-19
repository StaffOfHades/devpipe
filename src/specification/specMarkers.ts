const gateMarkers = ["OPEN", "DECIDED", "VERDICT", "NEEDS-WEB"] as const;

// A marker as the parsers take it: a gate marker or a stamp line's, with its colon.
export type SpecMarker = `${(typeof gateMarkers)[number] | "SPEC-FORMAT" | "BASE-COMMIT"}:`;

// Console and lint lines quote a marker line's start, never the whole line.
const haltDetailExcerptCharacterCap = 160;
export const lintFindingExcerptCharacterCap = 60;

// Format 2: list bullets, numbering, blockquotes and emphasis in front of a marker are read
// through. Under format 1 `- OPEN: …` was a question to the human and plain prose to the gate,
// so the run carried on past it — a gate must fail closed on the shape models write by habit.
const markerDecorationSource = "(?:(?:[-*+>]|\\d+[.)])\\s+)*[*_`]*";
const markerDecorationPattern = new RegExp(`^${markerDecorationSource}`);

export function markerLinePattern(marker: SpecMarker | (typeof gateMarkers)[number]): RegExp {
  const markerWord = marker.endsWith(":") ? marker.slice(0, -1) : marker;
  return new RegExp(`^${markerDecorationSource}${markerWord}(?:-\\d+)?[*_\`]*:`);
}

const decidedLinePattern = markerLinePattern("DECIDED:");

// A question is also read through heading hashes and task-list checkboxes, ticked or not:
// `### OPEN: …` and `- [ ] OPEN: …` are shapes models write, and a gate that reads them as
// prose runs on past a question. Only the halting side is widened — a DECIDED: under either
// decoration still answers nothing, so no shape passes a gate that did not pass before.
const questionDecorationSource = "(?:(?:[-*+>]|#{1,6}|\\d+[.)]|\\[[ xX]\\])\\s+)*[*_`]*";
const questionDecorationPattern = new RegExp(`^${questionDecorationSource}`);

function questionLinePattern(marker: SpecMarker): RegExp {
  return new RegExp(`^${questionDecorationSource}${marker.slice(0, -1)}(?:-\\d+)?[*_\`]*:`);
}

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
  const linePattern = questionLinePattern(marker);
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
export function startsWrappedLine(documentLines: string[], lineIndex: number): boolean {
  const line = documentLines[lineIndex];
  if (questionDecorationPattern.exec(line.trimStart())?.[0] !== "") return false;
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

// REQUEST_CHANGES is read more loosely than APPROVE, so the two can only disagree toward
// another review round: through numbering, a checkbox and emphasis on either side of the
// colon, and anywhere after the marker — `VERDICT: APPROVE or REQUEST_CHANGES` is no approval.
const requestChangesLinePattern = /^(?:[\s*_#>`+-]|\d+[.)]\s|\[[ xX]\]\s)*VERDICT(?:-\d+)?[*_`]*:.*REQUEST_CHANGES/i;

export function verdictLines(reviewDocument: string): string[] {
  return reviewDocument
    .split("\n")
    .map((line) => (requestChangesLinePattern.test(line) ? "REQUEST_CHANGES" : verdictLinePattern.exec(line)?.[1]?.toUpperCase()))
    .filter((verdict): verdict is string => verdict !== undefined);
}

export type ReviewVerdict = "APPROVE" | "REQUEST_CHANGES";

export function reviewVerdict(reviewDocument: string): ReviewVerdict | "MISSING" {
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
