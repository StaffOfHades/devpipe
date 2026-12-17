import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalPath, commitRepositoryPaths } from "./specRepository.js";
import { inheritedNodeOptionsVariable, type NodeTestResultLine } from "./tddReporter.js";

export type TestFramework = "node:test" | "jest" | "vitest" | "rspec";

// The placeholder token is matched ignoring case, `_` and `-`, so devpipeTddStub (a JS
// identifier) and DevpipeTddStub (a Ruby constant) name the same thing as devpipe-tdd-stub.
export const tddStubToken = "devpipe_tdd_stub";
const normalizedTddStubToken = "devpipetddstub";

// tdd's file record is its own checkpoint commits (hooks.ts names them), so it survives
// resume and needs no spec file; the unmark commit closes a round.
const tddCheckpointSubjectPrefix = "agent(tdd): checkpoint ";
export const tddUnmarkCommitSubject = "devpipe(tdd): unmark tdd tests";

function normalizedForTokenMatch(text: string): string {
  return text.toLowerCase().replace(/[_-]/g, "");
}

export function isTddStubPath(relativePath: string): boolean {
  return normalizedForTokenMatch(relativePath).includes(normalizedTddStubToken);
}

// AC2: `test` in any folder or file name covers node:test's default globs and jest's
// __tests__ and .test. files; a spec folder, _spec.rb and .spec.<js|ts> cover the RSpec,
// jest and vitest defaults. Permissive by construction (`latest/` passes) — the rule keeps
// the stage out of production code by habit, the red check and review do the rest.
export function isTddWritablePath(relativePath: string): boolean {
  const pathSegments = relativePath.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
  if (pathSegments.length === 0) return false;
  const fileName = pathSegments[pathSegments.length - 1];
  return (
    pathSegments.some((segment) => /test/i.test(segment)) ||
    isTddStubPath(relativePath) ||
    pathSegments.slice(0, -1).includes("spec") ||
    fileName.endsWith("_spec.rb") ||
    /\.spec\.[cm]?[jt]sx?$/.test(fileName)
  );
}

interface PackageManifest {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  jest?: { testRunner?: unknown };
}

// test.failing exists only in jest-circus, the default runner since jest 27; an explicit
// jasmine runner rules jest out.
function jestRunsOnCircus(dependencies: Record<string, string>, manifest: PackageManifest): boolean {
  if (typeof manifest.jest?.testRunner === "string" && /jasmine/.test(manifest.jest.testRunner)) return false;
  if ("jest-circus" in dependencies) return true;
  const jestMajorVersion = Number(/(\d+)/.exec(dependencies.jest ?? "")?.[1] ?? 0);
  return jestMajorVersion >= 27;
}

export function detectTestFrameworks(repositoryDirectory: string): TestFramework[] {
  const detectedFrameworks: TestFramework[] = [];
  const manifestPath = join(repositoryDirectory, "package.json");
  if (existsSync(manifestPath)) {
    let manifest: PackageManifest = {};
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
    } catch {}
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    const scriptText = Object.values(manifest.scripts ?? {})
      .filter((script): script is string => typeof script === "string")
      .join("\n");
    if (/\bnode\b[^&|;\n]*\s--test\b/.test(scriptText)) detectedFrameworks.push("node:test");
    if (("jest" in dependencies || "jest-circus" in dependencies) && jestRunsOnCircus(dependencies, manifest)) {
      detectedFrameworks.push("jest");
    }
    if ("vitest" in dependencies) detectedFrameworks.push("vitest");
  }
  const gemLockPath = join(repositoryDirectory, "Gemfile.lock");
  if (existsSync(gemLockPath) && /^\s+rspec-rails\b/m.test(readFileSync(gemLockPath, "utf8"))) detectedFrameworks.push("rspec");
  return detectedFrameworks;
}

// Canonical marker forms (prompts/tdd.md requires them) so code can count and strip them
// exactly: node:test `{ todo: true }`, jest `.failing(`, vitest `.fails(`, RSpec
// `pending("devpipe tdd")`. Each keeps the test body running and the suite green while it fails.
type TestLanguage = "javascript" | "ruby";
type MarkerKind = "node-todo" | "expected-failure" | "rspec-pending";

// RSpec reports the reason as the example's pending_message, which is how the red check tells
// tdd's marker from every other way an example ends up pending.
const rspecPendingReason = "devpipe tdd";

const markerPatternSources: Record<MarkerKind, string> = {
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
function isMarkedSubtestLine(lineText: string): boolean {
  return !isJavascriptDeclarationLine(lineText) && new RegExp(markedSubtestPatternSource).test(lineText);
}

function isStrippableNodeTodoLine(lineText: string): boolean {
  return isJavascriptDeclarationLine(lineText) && new RegExp(markerPatternSources["node-todo"]).test(lineText);
}

// `{ todo: true }` on any other line (`await test(…)`, a test sharing its line with
// `describe(`, the options on a line of their own) is neither counted nor stripped, and left
// standing it keeps a failing test from ever failing the suite. Code cannot tell such a marker
// from test data of the same shape, so both are refused on the lines tdd added.
function strayNodeTodoLineNumbers(fileText: string, relativePath: string, addedLineNumbers: Set<number>): number[] {
  if (testLanguageOf(relativePath) !== "javascript") return [];
  const nodeTodoPattern = new RegExp(markerPatternSources["node-todo"]);
  return fileText
    .split("\n")
    .flatMap((lineText, lineIndex) =>
      addedLineNumbers.has(lineIndex + 1) && !isJavascriptDeclarationLine(lineText) && nodeTodoPattern.test(lineText) ? [lineIndex + 1] : [],
    );
}

const canonicalNodeTodoAdvice = 'declare the test as test("name", { todo: true }, …) opening its own line';
const canonicalRspecPendingAdvice = `write pending("${rspecPendingReason}") as the example's first statement and name the reason nowhere else`;

// The reason anywhere but the canonical statement (`skip("devpipe tdd")`, `skip:` or `pending:`
// metadata) makes RSpec report the example exactly as a marked one, and the unmark cannot
// remove it: a skipped example would stay skipped past validate.
function strayRspecReasonLineNumbers(fileText: string, relativePath: string, addedLineNumbers: Set<number>): number[] {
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
  return addedLineTexts.reduce((declarationTotal, lineText) => declarationTotal + countPatternMatches(lineText, declarationPatternSources[language]), 0);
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

export function addedLineNumbersOfDiff(unifiedDiffText: string): Set<number> {
  const addedLineNumbers = new Set<number>();
  for (const hunkHeader of unifiedDiffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const firstLine = Number(hunkHeader[1]);
    const lineCount = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
    for (let lineNumber = firstLine; lineNumber < firstLine + lineCount; lineNumber += 1) addedLineNumbers.add(lineNumber);
  }
  return addedLineNumbers;
}

function git(repositoryDirectory: string, gitArguments: string[]): string {
  return execFileSync("git", ["-c", "core.quotePath=false", ...gitArguments], { cwd: repositoryDirectory, stdio: "pipe" }).toString();
}

function fileAtCommit(repositoryDirectory: string, commitSha: string, relativePath: string): string | undefined {
  try {
    return git(repositoryDirectory, ["show", `${commitSha}:${relativePath}`]);
  } catch {
    return undefined;
  }
}

function workingTreeFile(repositoryDirectory: string, relativePath: string): string | undefined {
  const filePath = join(repositoryDirectory, relativePath);
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : undefined;
}

// Lines added since the commit, read against the working tree: a human's uncommitted hand fix
// to a tdd test is part of what the check judges.
function addedLinesSince(repositoryDirectory: string, sinceSha: string, relativePath: string): Set<number> {
  return addedLineNumbersOfDiff(git(repositoryDirectory, ["diff", "-U0", "--no-color", "--no-ext-diff", sinceSha, "--", relativePath]));
}

interface RepositoryCommit {
  sha: string;
  subject: string;
  changedPaths: string[];
}

export interface TddRecord {
  // Parent of tdd's first checkpoint: what "tdd's markers" and "tdd created" are measured against.
  preTddSha: string;
  filePaths: string[];
  // A round is tdd's checkpoints after the last unmark commit; a tdd rerun opens a new one.
  roundBaseSha: string;
  roundFilePaths: string[];
  unmarkCommitSha: string | undefined;
}

function commitsSinceBase(repositoryDirectory: string, baseCommitSha: string): RepositoryCommit[] {
  return git(repositoryDirectory, ["log", "--reverse", "--no-renames", "--format=%x01%H%x02%s", "--name-only", `${baseCommitSha}..HEAD`])
    .split("\x01")
    .filter((commitChunk) => commitChunk.trim() !== "")
    .map((commitChunk) => {
      const [headerLine, ...pathLines] = commitChunk.split("\n");
      const [sha, subject] = headerLine.split("\x02");
      return { sha, subject, changedPaths: pathLines.filter((pathLine) => pathLine.trim() !== "") };
    });
}

const uniquePaths = (commits: RepositoryCommit[]) => [...new Set(commits.flatMap((commit) => commit.changedPaths))];

export function readTddRecord(repositoryDirectory: string, baseCommitSha: string | undefined): TddRecord | undefined {
  if (baseCommitSha === undefined) return undefined;
  let commits: RepositoryCommit[];
  try {
    commits = commitsSinceBase(repositoryDirectory, baseCommitSha);
  } catch {
    return undefined;
  }
  const isCheckpoint = (commit: RepositoryCommit) => commit.subject.startsWith(tddCheckpointSubjectPrefix);
  const checkpointCommits = commits.filter(isCheckpoint);
  if (checkpointCommits.length === 0) return undefined;
  const lastUnmarkIndex = commits.map((commit) => commit.subject).lastIndexOf(tddUnmarkCommitSubject);
  const roundCheckpointCommits = commits.slice(lastUnmarkIndex + 1).filter(isCheckpoint);
  const parentOf = (commitSha: string) => git(repositoryDirectory, ["rev-parse", `${commitSha}^`]).trim();
  const preTddSha = parentOf(checkpointCommits[0].sha);
  return {
    preTddSha,
    filePaths: uniquePaths(checkpointCommits),
    roundBaseSha: roundCheckpointCommits.length > 0 ? parentOf(roundCheckpointCommits[0].sha) : preTddSha,
    roundFilePaths: uniquePaths(roundCheckpointCommits),
    unmarkCommitSha: roundCheckpointCommits.length === 0 ? commits[lastUnmarkIndex].sha : undefined,
  };
}

// AC2b, after implement: a marker tdd added that still stands, or a placeholder tdd created
// that still exists, fails validate like a failing test.
export function tddValidationFailures(repositoryDirectory: string, baseCommitSha: string | undefined): string[] {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord) return [];
  const failures: string[] = [];
  for (const relativePath of tddRecord.filePaths) {
    const currentText = workingTreeFile(repositoryDirectory, relativePath);
    const preTddText = fileAtCommit(repositoryDirectory, tddRecord.preTddSha, relativePath);
    if (isTddStubPath(relativePath)) {
      if (currentText !== undefined && preTddText === undefined) {
        failures.push(`FAILED: tdd placeholder still exists — ${relativePath} (replace it with real code at the real path and delete it)`);
      }
      continue;
    }
    if (currentText === undefined) continue;
    const remainingMarkers = countTddMarkers(currentText, relativePath) - countTddMarkers(preTddText ?? "", relativePath);
    if (remainingMarkers > 0) failures.push(`FAILED: ${remainingMarkers} tdd expected-failure marker(s) remain in ${relativePath}`);
    const strayLineNumbers = strayNodeTodoLineNumbers(currentText, relativePath, addedLinesSince(repositoryDirectory, tddRecord.preTddSha, relativePath));
    if (strayLineNumbers.length > 0) {
      failures.push(
        `FAILED: { todo: true } outside a test declaration remains in ${relativePath} (line ${strayLineNumbers.join(", ")}) — remove the marker; spell test data of that shape another way`,
      );
    }
  }
  return failures;
}

// Existing test files in which tdd changed or removed lines that were there before it. A marker
// added to an existing declaration and stripped again nets to nothing, so what counts here is
// what tdd rewrote: the reviewer is told, because a loosened assertion looks like any other edit.
export function existingTestFilesChangedByTdd(repositoryDirectory: string, baseCommitSha: string | undefined): string[] {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord?.unmarkCommitSha) return [];
  const tddTestPaths = tddRecord.filePaths.filter((relativePath) => !isTddStubPath(relativePath));
  if (tddTestPaths.length === 0) return [];
  return git(repositoryDirectory, ["diff", "--numstat", "--no-renames", tddRecord.preTddSha, tddRecord.unmarkCommitSha, "--", ...tddTestPaths])
    .split("\n")
    .flatMap((numstatLine) => {
      const [, removedLineCount, changedPath] = numstatLine.split("\t");
      return changedPath !== undefined && Number(removedLineCount) > 0 ? [changedPath] : [];
    });
}

export function tddFilesChangedSinceUnmark(repositoryDirectory: string, baseCommitSha: string | undefined): string[] {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord?.unmarkCommitSha) return [];
  const tddTestPaths = tddRecord.filePaths.filter((relativePath) => !isTddStubPath(relativePath));
  if (tddTestPaths.length === 0) return [];
  return git(repositoryDirectory, ["diff", "--name-only", tddRecord.unmarkCommitSha, "--", ...tddTestPaths])
    .split("\n")
    .filter((changedPath) => changedPath !== "");
}

export interface SuiteRunOutcome {
  passed: boolean;
  failureReport: string;
}

// The validation commands, run with extra environment; the caller owns command execution.
// expectedResult only shapes how the caller reports the run; the outcome is judged here.
export type SuiteResult = NodeTestResultLine["outcome"];

export type TddSuiteRunner = (
  extraEnvironment: Record<string, string>,
  runLabel: string,
  expectedResult: SuiteResult,
) => SuiteRunOutcome;

export type TddRedCheckOutcome =
  | { outcome: "not-applicable" }
  | { outcome: "confirmed"; summaryLine: string }
  | { outcome: "halt"; haltReason: string; detailLines: string[] };

interface TddRoundFile {
  relativePath: string;
  addedLineNumbers: Set<number>;
  currentText: string;
  markerCount: number;
  nodeTodoMarkerCount: number;
  rspecMarkerCount: number;
}

function tddRoundFiles(repositoryDirectory: string, tddRecord: TddRecord): TddRoundFile[] {
  return tddRecord.roundFilePaths
    .filter((relativePath) => !isTddStubPath(relativePath))
    .flatMap((relativePath) => {
      const currentText = workingTreeFile(repositoryDirectory, relativePath);
      if (currentText === undefined) return [];
      const roundBaseText = fileAtCommit(repositoryDirectory, tddRecord.roundBaseSha, relativePath) ?? "";
      const markersAdded = (markerKind?: MarkerKind) =>
        countTddMarkers(currentText, relativePath, markerKind) - countTddMarkers(roundBaseText, relativePath, markerKind);
      return [
        {
          relativePath,
          addedLineNumbers: addedLinesSince(repositoryDirectory, tddRecord.roundBaseSha, relativePath),
          currentText,
          markerCount: markersAdded(),
          nodeTodoMarkerCount: markersAdded("node-todo"),
          rspecMarkerCount: markersAdded("rspec-pending"),
        },
      ];
    });
}

function addedLineTexts(roundFile: TddRoundFile): string[] {
  return roundFile.currentText.split("\n").filter((_lineText, lineIndex) => roundFile.addedLineNumbers.has(lineIndex + 1));
}

function staticRedCheckProblems(roundFiles: TddRoundFile[]): string[] {
  const problems: string[] = [];
  for (const roundFile of roundFiles) {
    const lineTexts = addedLineTexts(roundFile);
    if (lineTexts.some((lineText) => normalizedForTokenMatch(lineText).includes(normalizedTddStubToken))) {
      problems.push(`${roundFile.relativePath} references a ${tddStubToken} placeholder — tests load production code at its real path (AC2d)`);
    }
    const fileLineTexts = roundFile.currentText.split("\n");
    const strayLineNumbers = strayNodeTodoLineNumbers(roundFile.currentText, roundFile.relativePath, roundFile.addedLineNumbers);
    const strayLineNumbersOutsideSubtests = strayLineNumbers.filter((lineNumber) => !isMarkedSubtestLine(fileLineTexts[lineNumber - 1]));
    if (strayLineNumbersOutsideSubtests.length < strayLineNumbers.length) {
      problems.push(`${roundFile.relativePath}: a subtest carries { todo: true } — mark only the test that declares it; its subtests inherit the marker`);
    }
    if (strayLineNumbersOutsideSubtests.length > 0) {
      problems.push(
        `${roundFile.relativePath} (line ${strayLineNumbersOutsideSubtests.join(", ")}): { todo: true } outside a test declaration, where code cannot remove it — ${canonicalNodeTodoAdvice}; spell test data of that shape another way`,
      );
    }
    const strayReasonLineNumbers = strayRspecReasonLineNumbers(roundFile.currentText, roundFile.relativePath, roundFile.addedLineNumbers);
    if (strayReasonLineNumbers.length > 0) {
      problems.push(
        `${roundFile.relativePath} (line ${strayReasonLineNumbers.join(", ")}): "${rspecPendingReason}" outside a pending statement, where code cannot remove it — ${canonicalRspecPendingAdvice}`,
      );
    }
    const declarationCount = countTestDeclarations(lineTexts, roundFile.relativePath);
    if (declarationCount > roundFile.markerCount) {
      problems.push(`${roundFile.relativePath}: ${declarationCount} tests added but only ${roundFile.markerCount} carry an expected-failure marker`);
    }
  }
  if (roundFiles.every((roundFile) => roundFile.markerCount <= 0)) problems.push("tdd added or changed no test carrying an expected-failure marker");
  return problems;
}

interface NestedNodeResult {
  result: NodeTestResultLine;
  subtestResults: NestedNodeResult[];
}

// node:test reports a test after its subtests, files one after another (TAP order; probed on
// Node 24.19 with and without process isolation), so a result owns the unclaimed results before
// it that nest deeper.
function nestedNodeResults(results: NodeTestResultLine[]): NestedNodeResult[] {
  const unclaimedResults: NestedNodeResult[] = [];
  for (const result of results) {
    const subtestResults: NestedNodeResult[] = [];
    while (unclaimedResults.length > 0 && (unclaimedResults[unclaimedResults.length - 1].result.nesting ?? 0) > (result.nesting ?? 0)) {
      subtestResults.unshift(unclaimedResults.pop() as NestedNodeResult);
    }
    unclaimedResults.push({ result, subtestResults });
  }
  return unclaimedResults;
}

function hasFailedSubtest(nestedResult: NestedNodeResult): boolean {
  return nestedResult.subtestResults.some((subtestResult) => subtestResult.result.outcome === "fail" || hasFailedSubtest(subtestResult));
}

function nodeResultProblems(resultsPath: string, repositoryDirectory: string, roundFiles: TddRoundFile[]): string[] {
  const markedTestCount = roundFiles.reduce((markerTotal, roundFile) => markerTotal + Math.max(0, roundFile.nodeTodoMarkerCount), 0);
  const resultsText = existsSync(resultsPath) ? readFileSync(resultsPath, "utf8").trim() : "";
  // With no node:test marker counted, the validation commands may not run node:test at all (a
  // mixed-framework target); results that did arrive are still judged.
  if (resultsText === "") return markedTestCount === 0 ? [] : ["node:test wrote no results — the reporter injected through NODE_OPTIONS did not run"];
  const results: NodeTestResultLine[] = [];
  for (const [lineIndex, resultLine] of resultsText.split("\n").entries()) {
    try {
      results.push(JSON.parse(resultLine) as NodeTestResultLine);
    } catch {
      return [
        `node:test results file ${resultsPath}, line ${lineIndex + 1}, is not JSON — another process wrote into it: ${resultLine.slice(0, 120)}`,
      ];
    }
  }
  const roundFileByPath = new Map(roundFiles.map((roundFile) => [roundFile.relativePath, roundFile]));
  const repositoryRoot = canonicalPath(repositoryDirectory);
  const problems: string[] = [];
  // Collection is counted by marked declaration line, not by result: a marked test declared in
  // a loop reports once per case, and those cases must not stand in for a marked test that was
  // never collected. A reported line that is not red has its own problem line.
  const reportedMarkerLines = new Set<string>();
  const judge = (nestedResult: NestedNodeResult, insideTodoSuite: boolean): void => {
    const { result } = nestedResult;
    if (result.suite) {
      nestedResult.subtestResults.forEach((subtestResult) => judge(subtestResult, insideTodoSuite || result.todo));
      return;
    }
    const relativePath = result.file ? relative(repositoryRoot, canonicalPath(result.file.replace(/^file:\/\//, ""))) : "";
    const place = `"${result.name}" (${relativePath}:${result.line})`;
    const roundFile = roundFileByPath.get(relativePath);
    // A collected file that declares no test (a shared helper under test/) is reported as one
    // result named by its path at line 1 (Node 24.19). It is no tdd test even when tdd added the
    // file; it still fails the check when the file throws on load.
    const isFileStandInResult = result.nesting === 0 && result.name === relativePath;
    if (!isFileStandInResult && result.line !== undefined && roundFile?.addedLineNumbers.has(result.line) === true) {
      // The runner is the authority on what is todo. A todo the unmark does not take away — the
      // suite around the test carries it, or the test has it in a form the strip cannot see
      // (`test.todo(`, options held in a variable, inherited from an older todo test) — would
      // outlive implement, and that test's failure would never fail validate.
      // A todo subtest's failure never fails its parent, so a marked test whose assertions sit
      // in subtests reports pass: it is red through them, and they are judged as part of it.
      const markerIsStrippable = isStrippableNodeTodoLine(roundFile.currentText.split("\n")[result.line - 1] ?? "");
      if (markerIsStrippable) reportedMarkerLines.add(`${relativePath}:${result.line}`);
      if (!result.todo) problems.push(`${place} was added by tdd without its todo marker`);
      else if (insideTodoSuite) {
        problems.push(`${place} is todo through the suite around it, which code cannot remove — mark each test, never a suite, and add no test to a suite that is already todo`);
      } else if (!markerIsStrippable) problems.push(`${place} is todo in a form code cannot remove — ${canonicalNodeTodoAdvice}`);
      else if (result.outcome !== "fail" && !hasFailedSubtest(nestedResult)) problems.push(`${place} passes before implement — it does not test the missing behavior`);
      return;
    }
    if (result.outcome === "fail" && !result.todo && !result.skip) problems.push(`${place} fails and is not a tdd test`);
    nestedResult.subtestResults.forEach((subtestResult) => judge(subtestResult, insideTodoSuite));
  };
  nestedNodeResults(results).forEach((nestedResult) => judge(nestedResult, false));
  if (reportedMarkerLines.size < markedTestCount) {
    problems.push(`only ${reportedMarkerLines.size} of ${markedTestCount} marked node:test tests were reported — the rest were not collected or not run`);
  }
  return problems;
}

interface RspecExample {
  file_path?: string;
  line_number?: number;
  status?: string;
  full_description?: string;
  pending_message?: string | null;
}

// An existing example tdd changed keeps its declaration line, the line RSpec reports; what tdd
// added there is the marker, the example's first statement.
function rspecMarkerOpensExample(roundFile: TddRoundFile, declarationLineNumber: number): boolean {
  const fileLineTexts = roundFile.currentText.split("\n");
  const firstStatementIndex = fileLineTexts.findIndex((lineText, lineIndex) => lineIndex >= declarationLineNumber && lineText.trim() !== "");
  return (
    firstStatementIndex !== -1 &&
    roundFile.addedLineNumbers.has(firstStatementIndex + 1) &&
    new RegExp(markerPatternSources["rspec-pending"]).test(fileLineTexts[firstStatementIndex])
  );
}

function rspecResultProblems(resultsPath: string, roundFiles: TddRoundFile[]): string[] {
  const markedExampleCount = roundFiles.reduce((markerTotal, roundFile) => markerTotal + Math.max(0, roundFile.rspecMarkerCount), 0);
  // With no RSpec marker counted, the validation commands may not run RSpec at all (a
  // mixed-framework target); results that did arrive are still judged.
  if (!existsSync(resultsPath)) return markedExampleCount === 0 ? [] : ["RSpec wrote no JSON results — SPEC_OPTS was not honoured"];
  let examples: RspecExample[];
  try {
    examples = (JSON.parse(readFileSync(resultsPath, "utf8")) as { examples?: RspecExample[] }).examples ?? [];
  } catch {
    return ["RSpec JSON results are unreadable"];
  }
  const roundFileByPath = new Map(roundFiles.map((roundFile) => [roundFile.relativePath, roundFile]));
  const problems: string[] = [];
  // Examples are counted by declaration line: one declared in a loop or a shared group reports
  // once per run of it, and those runs must not stand in for a marked example that was never
  // collected. A reported line that is not confirmed has its own problem line.
  const reportedLinesByPath = new Map<string, Set<number>>();
  const confirmedLinesByPath = new Map<string, Set<number>>();
  const recordLine = (linesByPath: Map<string, Set<number>>, relativePath: string, lineNumber: number) =>
    linesByPath.set(relativePath, (linesByPath.get(relativePath) ?? new Set<number>()).add(lineNumber));
  for (const example of examples) {
    const relativePath = (example.file_path ?? "").replace(/^\.\//, "");
    const place = `"${example.full_description}" (${relativePath}:${example.line_number})`;
    const roundFile = roundFileByPath.get(relativePath);
    const isTddExample =
      example.line_number !== undefined &&
      roundFile !== undefined &&
      (roundFile.addedLineNumbers.has(example.line_number) || rspecMarkerOpensExample(roundFile, example.line_number));
    if (!isTddExample) {
      if (example.status === "failed") problems.push(`${place} fails and is not a tdd test`);
      continue;
    }
    recordLine(reportedLinesByPath, relativePath, example.line_number as number);
    if (example.status === "failed") problems.push(`${place} passes before implement (RSpec fails a pending example that passes)`);
    else if (example.status !== "pending") problems.push(`${place} is ${example.status}, not pending`);
    else if (example.pending_message !== rspecPendingReason) {
      // RSpec gives a skipped example (xit, `skip:` metadata, an x-prefixed group around it) the
      // same pending status as an expected failure, though its body never runs; only the reason
      // tells them apart, and the unmark removes none of those forms.
      problems.push(
        `${place} is pending as "${example.pending_message ?? "no reason given"}", not under tdd's marker — a skipped example never runs, and code removes only its own marker; ${canonicalRspecPendingAdvice}`,
      );
    } else recordLine(confirmedLinesByPath, relativePath, example.line_number as number);
  }
  // Per file and exact, both ways: a surplus in one file must not cover a marked example that
  // another file never ran, and an example pending under the reason with no statement of its own
  // has it from somewhere code did not count, so nothing shows the strip takes it away.
  for (const roundFile of roundFiles) {
    const expectedCount = Math.max(0, roundFile.rspecMarkerCount);
    const reportedCount = reportedLinesByPath.get(roundFile.relativePath)?.size ?? 0;
    const confirmedCount = confirmedLinesByPath.get(roundFile.relativePath)?.size ?? 0;
    if (reportedCount < expectedCount) {
      problems.push(`only ${reportedCount} of ${expectedCount} pending RSpec examples reported in ${roundFile.relativePath} — the rest were not collected or not run`);
    } else if (confirmedCount > expectedCount) {
      problems.push(
        `${confirmedCount} examples in ${roundFile.relativePath} are pending as "${rspecPendingReason}" but only ${expectedCount} carry the statement — ${canonicalRspecPendingAdvice}`,
      );
    }
  }
  return problems;
}

const shellQuoted = (value: string) => `"${value.replace(/(["\\])/g, "\\$1")}"`;

// node:test and RSpec are the only runners whose reporter can be chosen from outside an opaque
// command such as `npm test` (web-research.md); the project's own console output is kept.
function reporterEnvironment(testFrameworks: TestFramework[], resultsDirectory: string): Record<string, string> {
  const extraEnvironment: Record<string, string> = {};
  if (testFrameworks.includes("node:test")) {
    const reporterModulePath = fileURLToPath(new URL("./tddReporter.js", import.meta.url));
    extraEnvironment[inheritedNodeOptionsVariable] = process.env.NODE_OPTIONS ?? "";
    extraEnvironment.NODE_OPTIONS = [
      process.env.NODE_OPTIONS ?? "",
      `--test-reporter=${shellQuoted(reporterModulePath)}`,
      `--test-reporter-destination=${shellQuoted(join(resultsDirectory, "node-test-results.jsonl"))}`,
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
    ].join(" ").trim();
  }
  if (testFrameworks.includes("rspec")) {
    extraEnvironment.SPEC_OPTS = [
      process.env.SPEC_OPTS ?? "",
      "--format progress --format json --out",
      shellQuoted(join(resultsDirectory, "rspec-results.json")),
    ].join(" ").trim();
  }
  return extraEnvironment;
}

function haltOutcome(haltReason: string, detailLines: string[]): TddRedCheckOutcome {
  return { outcome: "halt", haltReason, detailLines };
}

// The red check (AC2a), at implement's entry whenever tdd's latest round is still marked:
// static rules first, then the suite with markers on (exit 0, and on node:test and RSpec every
// tdd test reported as an expected failure), then code removes the markers and the suite must
// fail. Unmarking by code is what keeps every tdd test free of implement's edits (AC2d).
// jest and vitest report an expected failure as a plain pass, so there exit 0 plus the failing
// unmarked rerun proves only that some tdd test was collected — the accepted weak spot.
export function confirmTddTestsRed(
  repositoryDirectory: string,
  baseCommitSha: string | undefined,
  testFrameworks: TestFramework[],
  runSuite: TddSuiteRunner,
): TddRedCheckOutcome {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord || tddRecord.unmarkCommitSha !== undefined) return { outcome: "not-applicable" };
  const roundFiles = tddRoundFiles(repositoryDirectory, tddRecord);
  const staticProblems = staticRedCheckProblems(roundFiles);
  if (staticProblems.length > 0) return haltOutcome("tdd tests break the marker rules", staticProblems);

  const resultsDirectory = mkdtempSync(join(tmpdir(), "devpipe-tdd-results-"));
  try {
    const markedRun = runSuite(reporterEnvironment(testFrameworks, resultsDirectory), "tdd red check (marked)", "pass");
    const markedRunProblems = [
      ...(testFrameworks.includes("node:test") ? nodeResultProblems(join(resultsDirectory, "node-test-results.jsonl"), repositoryDirectory, roundFiles) : []),
      ...(testFrameworks.includes("rspec") ? rspecResultProblems(join(resultsDirectory, "rspec-results.json"), roundFiles) : []),
    ];
    if (!markedRun.passed || markedRunProblems.length > 0) {
      return haltOutcome("the suite is not red-by-marker: a tdd test passes early or something else fails", [
        ...markedRunProblems,
        ...(markedRun.passed ? [] : [markedRun.failureReport]),
      ]);
    }
  } finally {
    rmSync(resultsDirectory, { recursive: true, force: true });
  }

  const unmarkedFiles = roundFiles.filter((roundFile) => roundFile.markerCount > 0);
  const restoreMarkedFiles = () => {
    for (const roundFile of unmarkedFiles) writeFileSync(join(repositoryDirectory, roundFile.relativePath), roundFile.currentText);
  };
  const markersLeft: string[] = [];
  for (const roundFile of unmarkedFiles) {
    const strippedText = stripTddMarkers(roundFile.currentText, roundFile.relativePath, roundFile.addedLineNumbers);
    if (countTddMarkers(roundFile.currentText, roundFile.relativePath) - countTddMarkers(strippedText, roundFile.relativePath) < roundFile.markerCount) {
      markersLeft.push(roundFile.relativePath);
    }
    writeFileSync(join(repositoryDirectory, roundFile.relativePath), strippedText);
  }
  if (markersLeft.length > 0) {
    restoreMarkedFiles();
    return haltOutcome("tdd markers could not be removed — write them in the canonical form prompts/tdd.md gives", markersLeft);
  }
  let unmarkedRun: ReturnType<TddSuiteRunner>;
  try {
    unmarkedRun = runSuite({}, "tdd red check (unmarked)", "fail");
  } catch (suiteError) {
    restoreMarkedFiles();
    throw suiteError;
  }
  if (unmarkedRun.passed) {
    restoreMarkedFiles();
    return haltOutcome("the tdd tests pass with their markers removed — they do not test the missing behavior", [
      `Markers restored in ${unmarkedFiles.map((roundFile) => roundFile.relativePath).join(", ")}.`,
    ]);
  }
  const unmarkedPaths = unmarkedFiles.map((roundFile) => roundFile.relativePath);
  if (!commitRepositoryPaths(repositoryDirectory, unmarkedPaths, tddUnmarkCommitSubject)) {
    restoreMarkedFiles();
    return haltOutcome("the unmarked tdd tests could not be committed", unmarkedPaths);
  }
  const markerTotal = unmarkedFiles.reduce((runningTotal, roundFile) => runningTotal + roundFile.markerCount, 0);
  return { outcome: "confirmed", summaryLine: `tdd: ${markerTotal} marked test(s) confirmed red; markers removed in ${unmarkedPaths.join(", ")}` };
}
