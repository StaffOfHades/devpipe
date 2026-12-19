import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { documentLineCount, specDocumentLineCap } from "./specFormat.js";
import { reviewMapFileNames, reviewTierFileNames, reviewTierOneFileName } from "./specFileNames.js";
import { listItemPattern } from "./specMarkers.js";

export interface ReviewMapEntry {
  // Undefined when the entry names no backticked path; it still counts toward the tier 1 cap.
  path: string | undefined;
  lineRange: string | undefined;
}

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

const headingLinePattern = /^ {0,3}#{1,6}(?:[ \t]|$)/;

function isListItemLine(line: string): boolean {
  return !thematicBreakPattern.test(line) && listItemPattern.test(line);
}

// In a document that has a list, the entries written outside it still count, or one stray
// bullet under a six-row table would leave tier 1 with a single entry. Two shapes, the ones the
// list-less reading exists for: a table's data rows, and a heading whose section holds no list
// item (one heading per entry, prose under it). A heading over a list is that list's title and
// its items are the entries; other prose is not counted — a list item's wrapped line can carry
// a backtick.
function entryLinesOutsideTheList(documentLines: string[]): string[] {
  const entryLines: string[] = [];
  let lineIsInTable = false;
  for (let lineIndex = 0; lineIndex < documentLines.length; lineIndex += 1) {
    const line = documentLines[lineIndex];
    const lineIsDelimiterRow = line.includes("|") && tableDelimiterRowPattern.test(line);
    if (lineIsDelimiterRow) {
      lineIsInTable = true;
      continue;
    }
    if (lineIsInTable && (!line.includes("|") || isListItemLine(line))) lineIsInTable = false;
    if (!line.includes("`")) continue;
    if (lineIsInTable) {
      entryLines.push(line);
    } else if (headingLinePattern.test(line)) {
      const linesAfterHeading = documentLines.slice(lineIndex + 1);
      const nextHeadingOffset = linesAfterHeading.findIndex((followingLine) => headingLinePattern.test(followingLine));
      const sectionLines = nextHeadingOffset === -1 ? linesAfterHeading : linesAfterHeading.slice(0, nextHeadingOffset);
      if (!sectionLines.some(isListItemLine)) entryLines.push(line);
    }
  }
  return entryLines;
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
    const listItemMatch = isListItemLine(line) ? listItemPattern.exec(line) : null;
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

// A file path as a model writes one: a folder separator or a file extension. `tdd` and
// `verifyToken` are words in backticks.
function isPathShaped(backtickedToken: string | undefined): boolean {
  return backtickedToken !== undefined && /\/|\.[A-Za-z0-9]{1,8}$/.test(backtickedToken);
}

// The entries are the outermost items that carry a backticked token. An item with none is a
// group heading ("- Security boundary") when items nested in it carry one, at any depth: they
// are counted in its place, or a tier 1 grouped by kind would pass the cap with any number of
// entries. So is an item whose token is a word, not a path ("- `tdd` split — moved code"), when
// items nested in it name files: those are the entries, and its other nested items stay the
// sub-detail they are under any entry. A bare file heading (the path, with or without a range, and nothing else but
// punctuation) asks no question of its own, so every item nested directly in it is one entry
// of that file in its place — whether it opens with a backticked range or is a question in
// prose, or four files grouped this way would hold any number of questions under the cap. Such
// an entry takes its own leading range when one parses, the heading's otherwise. A heading's
// own range is a place to read too: it stays an entry unless a nested item without a range
// takes it over. Empty when nothing in the item carries a token.
function backtickedEntriesOfListItem(listItem: ReviewMapListItem): ReviewMapEntry[] {
  const entryOfItem = reviewMapEntryOfLine(listItem.text);
  if (entryOfItem.path === undefined) return listItem.nestedItems.flatMap(backtickedEntriesOfListItem);
  if (!isPathShaped(entryOfItem.path)) {
    const entriesOfNestedFiles = listItem.nestedItems.flatMap(backtickedEntriesOfListItem).filter((nestedEntry) => isPathShaped(nestedEntry.path));
    if (entriesOfNestedFiles.length > 0) return entriesOfNestedFiles;
  }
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
// all falls back to its backticked lines; one with a list adds its table rows and list-less
// heading sections to the list's entries.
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
  const entriesOfListItems = topLevelItems.flatMap((topLevelItem) => {
    const backtickedEntries = backtickedEntriesOfListItem(topLevelItem);
    return backtickedEntries.length > 0 ? backtickedEntries : [pathlessReviewMapEntry];
  });
  return [...entriesOfListItems, ...entryLinesOutsideTheList(documentLines).map(reviewMapEntryOfLine)];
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

export const reviewTierOneEntryCap = 4;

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
