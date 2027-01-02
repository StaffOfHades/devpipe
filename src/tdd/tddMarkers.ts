// Canonical marker forms (prompts/tdd.md requires them) so code can count and strip them
// exactly: node:test `{ todo: true }`, jest `.failing(`, vitest `.fails(`, RSpec
// `pending("devpipe tdd")`. Each keeps the test body running and the suite green while it fails.
type TestLanguage = "javascript" | "ruby";
export type MarkerKind = "node-todo" | "expected-failure" | "rspec-pending";

// RSpec reports the reason as the example's pending_message, which is how the red check tells
// tdd's marker from every other way an example ends up pending.
export const rspecPendingReason = "devpipe tdd";

export const markerPatternSources: Record<MarkerKind, string> = {
  "node-todo": "\\{\\s*todo\\s*:\\s*true\\s*\\}",
  "expected-failure": "\\b(?:test|it)\\.(?:failing|fails)\\s*\\(",
  "rspec-pending": `\\bpending\\s*\\(?\\s*(["'])${rspecPendingReason}\\1\\s*\\)?`,
};
const markerKindsOfLanguage: Record<TestLanguage, MarkerKind[]> = {
  javascript: ["node-todo", "expected-failure"],
  ruby: ["rspec-pending"],
};
// A declaration opens its line, as the canonical forms do: `it (` inside a test name or a
// comment is text, and a subtest (`t.test(`) belongs to the test that declares it. RSpec's
// x-prefixed examples count, so one added without a marker is refused before the suite runs.
const declarationPatternSources: Record<TestLanguage, string> = {
  javascript: "^\\s*(?:test|it)(?:\\.\\w+)?\\s*\\(",
  ruby: "^\\s*x?(?:it|specify|example|scenario)(?=\\s*\\(|\\s+[\"'{]|\\s+do\\b)",
};
const markedSubtestPatternSource = `\\.(?:test|it)\\s*\\(.*${markerPatternSources["node-todo"]}`;

function testLanguageOf(relativePath: string): TestLanguage | undefined {
  if (relativePath.endsWith(".rb")) return "ruby";
  if (/\.[cm]?[jt]sx?$/.test(relativePath)) return "javascript";
  return undefined;
}

function countPatternMatches(text: string, patternSource: string): number {
  return [...text.matchAll(new RegExp(patternSource, "gm"))].length;
}

// `{ todo: true }` is also plain data (a todo-list fixture), so it is a marker only on a line
// that declares a test — where the prompt requires it.
function isJavascriptDeclarationLine(lineText: string): boolean {
  return new RegExp(declarationPatternSources.javascript).test(lineText);
}

// The unmark strips declaration lines only, so a marker on a subtest would outlive it and keep
// that subtest's failure from ever failing the suite.
export function isMarkedSubtestLine(lineText: string): boolean {
  return !isJavascriptDeclarationLine(lineText) && new RegExp(markedSubtestPatternSource).test(lineText);
}

export function isStrippableNodeTodoLine(lineText: string): boolean {
  return isJavascriptDeclarationLine(lineText) && new RegExp(markerPatternSources["node-todo"]).test(lineText);
}

// `{ todo: true }` on any other line (`await test(…)`, a test sharing its line with
// `describe(`, the options on a line of their own) is neither counted nor stripped, and left
// standing it keeps a failing test from ever failing the suite. Code cannot tell such a marker
// from test data of the same shape, so both are refused on the lines tdd added.
export function strayNodeTodoLineNumbers(fileText: string, relativePath: string, addedLineNumbers: Set<number>): number[] {
  if (testLanguageOf(relativePath) !== "javascript") return [];
  const nodeTodoPattern = new RegExp(markerPatternSources["node-todo"]);
  return fileText
    .split("\n")
    .flatMap((lineText, lineIndex) =>
      addedLineNumbers.has(lineIndex + 1) && !isJavascriptDeclarationLine(lineText) && nodeTodoPattern.test(lineText)
        ? [lineIndex + 1]
        : [],
    );
}

export const canonicalNodeTodoAdvice = 'declare the test as test("name", { todo: true }, …) opening its own line';
export const canonicalRspecPendingAdvice = `write pending("${rspecPendingReason}") as the example's first statement and name the reason nowhere else`;

// The reason anywhere but the canonical statement (`skip("devpipe tdd")`, `skip:` or `pending:`
// metadata) makes RSpec report the example exactly as a marked one, and the unmark cannot
// remove it: a skipped example would stay skipped past validate.
export function strayRspecReasonLineNumbers(fileText: string, relativePath: string, addedLineNumbers: Set<number>): number[] {
  if (testLanguageOf(relativePath) !== "ruby") return [];
  const rspecPendingPattern = new RegExp(markerPatternSources["rspec-pending"], "g");
  return fileText
    .split("\n")
    .flatMap((lineText, lineIndex) =>
      addedLineNumbers.has(lineIndex + 1) && lineText.replace(rspecPendingPattern, "").includes(rspecPendingReason) ? [lineIndex + 1] : [],
    );
}

function countMarkerKind(fileText: string, markerKind: MarkerKind): number {
  if (markerKind !== "node-todo") return countPatternMatches(fileText, markerPatternSources[markerKind]);
  return fileText
    .split("\n")
    .filter(isJavascriptDeclarationLine)
    .reduce((markerTotal, lineText) => markerTotal + countPatternMatches(lineText, markerPatternSources["node-todo"]), 0);
}

export function countTddMarkers(fileText: string, relativePath: string, markerKind?: MarkerKind): number {
  const language = testLanguageOf(relativePath);
  if (language === undefined) return 0;
  return markerKindsOfLanguage[language]
    .filter((kind) => markerKind === undefined || kind === markerKind)
    .reduce((markerTotal, kind) => markerTotal + countMarkerKind(fileText, kind), 0);
}

export function countTestDeclarations(addedLineTexts: string[], relativePath: string): number {
  const language = testLanguageOf(relativePath);
  if (language === undefined) return 0;
  return addedLineTexts.reduce(
    (declarationTotal, lineText) => declarationTotal + countPatternMatches(lineText, declarationPatternSources[language]),
    0,
  );
}

// Strips markers from the given (1-based) lines only, so a pre-existing marker elsewhere in an
// edited test file is never touched. A line left blank by the strip was the marker's own line.
export function stripTddMarkers(fileText: string, relativePath: string, addedLineNumbers: Set<number>): string {
  const language = testLanguageOf(relativePath);
  if (language === undefined) return fileText;
  const keptLines: string[] = [];
  fileText.split("\n").forEach((lineText, lineIndex) => {
    if (!addedLineNumbers.has(lineIndex + 1)) {
      keptLines.push(lineText);
      return;
    }
    const strippedLine =
      language === "ruby"
        ? lineText.replace(new RegExp(`${markerPatternSources["rspec-pending"]}\\s*;?\\s*`, "g"), "")
        : (isJavascriptDeclarationLine(lineText)
            ? lineText.replace(new RegExp(`${markerPatternSources["node-todo"]}\\s*,?\\s*`, "g"), "")
            : lineText
          ).replace(/\b(test|it)\.(?:failing|fails)(\s*\()/g, "$1$2");
    if (strippedLine.trim() === "" && lineText.trim() !== "") return;
    keptLines.push(strippedLine);
  });
  return keptLines.join("\n");
}
