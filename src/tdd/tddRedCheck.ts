import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalPath, commitRepositoryPaths } from "../specification/specRepository.js";
import {
  canonicalNodeTodoAdvice,
  canonicalRspecPendingAdvice,
  countTddMarkers,
  countTestDeclarations,
  isMarkedSubtestLine,
  isStrippableNodeTodoLine,
  type MarkerKind,
  markerPatternSources,
  rspecPendingReason,
  strayNodeTodoLineNumbers,
  strayRspecReasonLineNumbers,
  stripTddMarkers,
} from "./tddMarkers.js";
import { isTddStubPath, normalizedForTokenMatch, normalizedTddStubToken, tddStubToken } from "./tddPaths.js";
import { addedLinesSince, fileAtCommit, readTddRecord, type TddRecord, tddUnmarkCommitSubject, workingTreeFile } from "./tddRecord.js";
import { inheritedNodeOptionsVariable, type NodeTestResultLine } from "./tddReporter.js";
import type { TestFramework } from "./testFrameworks.js";

export interface SuiteRunOutcome {
  passed: boolean;
  failureReport: string;
}

// The validation commands, run with extra environment; the caller owns command execution.
// expectedResult only shapes how the caller reports the run; the outcome is judged here.
export type SuiteResult = "pass" | "fail";

export type TddSuiteRunner = (extraEnvironment: Record<string, string>, runLabel: string, expectedResult: SuiteResult) => SuiteRunOutcome;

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
      problems.push(
        `${roundFile.relativePath} references a ${tddStubToken} placeholder — tests load production code at its real path (AC2d)`,
      );
    }
    const fileLineTexts = roundFile.currentText.split("\n");
    const strayLineNumbers = strayNodeTodoLineNumbers(roundFile.currentText, roundFile.relativePath, roundFile.addedLineNumbers);
    const strayLineNumbersOutsideSubtests = strayLineNumbers.filter((lineNumber) => !isMarkedSubtestLine(fileLineTexts[lineNumber - 1]));
    if (strayLineNumbersOutsideSubtests.length < strayLineNumbers.length) {
      problems.push(
        `${roundFile.relativePath}: a subtest carries { todo: true } — mark only the test that declares it; its subtests inherit the marker`,
      );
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
      problems.push(
        `${roundFile.relativePath}: ${declarationCount} tests added but only ${roundFile.markerCount} carry an expected-failure marker`,
      );
    }
  }
  if (roundFiles.every((roundFile) => roundFile.markerCount <= 0))
    problems.push("tdd added or changed no test carrying an expected-failure marker");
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
    for (
      let lastUnclaimed = unclaimedResults.at(-1);
      lastUnclaimed !== undefined && (lastUnclaimed.result.nesting ?? 0) > (result.nesting ?? 0);
      lastUnclaimed = unclaimedResults.at(-1)
    ) {
      unclaimedResults.pop();
      subtestResults.unshift(lastUnclaimed);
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
  if (resultsText === "")
    return markedTestCount === 0 ? [] : ["node:test wrote no results — the reporter injected through NODE_OPTIONS did not run"];
  const results: NodeTestResultLine[] = [];
  for (const [lineIndex, resultLine] of resultsText.split("\n").entries()) {
    try {
      const result: NodeTestResultLine = JSON.parse(resultLine);
      results.push(result);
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
      for (const subtestResult of nestedResult.subtestResults) judge(subtestResult, insideTodoSuite || result.todo);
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
        problems.push(
          `${place} is todo through the suite around it, which code cannot remove — mark each test, never a suite, and add no test to a suite that is already todo`,
        );
      } else if (!markerIsStrippable) problems.push(`${place} is todo in a form code cannot remove — ${canonicalNodeTodoAdvice}`);
      else if (result.outcome !== "fail" && !hasFailedSubtest(nestedResult))
        problems.push(`${place} passes before implement — it does not test the missing behavior`);
      return;
    }
    if (result.outcome === "fail" && !result.todo && !result.skip) problems.push(`${place} fails and is not a tdd test`);
    for (const subtestResult of nestedResult.subtestResults) judge(subtestResult, insideTodoSuite);
  };
  for (const nestedResult of nestedNodeResults(results)) judge(nestedResult, false);
  if (reportedMarkerLines.size < markedTestCount) {
    problems.push(
      `only ${reportedMarkerLines.size} of ${markedTestCount} marked node:test tests were reported — the rest were not collected or not run`,
    );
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
  const firstStatementIndex = fileLineTexts.findIndex(
    (lineText, lineIndex) => lineIndex >= declarationLineNumber && lineText.trim() !== "",
  );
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
    const rspecResults: { examples?: RspecExample[] } = JSON.parse(readFileSync(resultsPath, "utf8"));
    examples = rspecResults.examples ?? [];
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
    // RSpec names every example's line; 0 stands for one it did not, and matches no declaration.
    const lineNumber = example.line_number ?? 0;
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
    recordLine(reportedLinesByPath, relativePath, lineNumber);
    if (example.status === "failed") problems.push(`${place} passes before implement (RSpec fails a pending example that passes)`);
    else if (example.status !== "pending") problems.push(`${place} is ${example.status}, not pending`);
    else if (example.pending_message !== rspecPendingReason) {
      // RSpec gives a skipped example (xit, `skip:` metadata, an x-prefixed group around it) the
      // same pending status as an expected failure, though its body never runs; only the reason
      // tells them apart, and the unmark removes none of those forms.
      problems.push(
        `${place} is pending as "${example.pending_message ?? "no reason given"}", not under tdd's marker — a skipped example never runs, and code removes only its own marker; ${canonicalRspecPendingAdvice}`,
      );
    } else recordLine(confirmedLinesByPath, relativePath, lineNumber);
  }
  // Per file and exact, both ways: a surplus in one file must not cover a marked example that
  // another file never ran, and an example pending under the reason with no statement of its own
  // has it from somewhere code did not count, so nothing shows the strip takes it away.
  for (const roundFile of roundFiles) {
    const expectedCount = Math.max(0, roundFile.rspecMarkerCount);
    const reportedCount = reportedLinesByPath.get(roundFile.relativePath)?.size ?? 0;
    const confirmedCount = confirmedLinesByPath.get(roundFile.relativePath)?.size ?? 0;
    if (reportedCount < expectedCount) {
      problems.push(
        `only ${reportedCount} of ${expectedCount} pending RSpec examples reported in ${roundFile.relativePath} — the rest were not collected or not run`,
      );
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
    ]
      .join(" ")
      .trim();
  }
  if (testFrameworks.includes("rspec")) {
    extraEnvironment.SPEC_OPTS = [
      process.env.SPEC_OPTS ?? "",
      "--format progress --format json --out",
      shellQuoted(join(resultsDirectory, "rspec-results.json")),
    ]
      .join(" ")
      .trim();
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
      ...(testFrameworks.includes("node:test")
        ? nodeResultProblems(join(resultsDirectory, "node-test-results.jsonl"), repositoryDirectory, roundFiles)
        : []),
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
    if (
      countTddMarkers(roundFile.currentText, roundFile.relativePath) - countTddMarkers(strippedText, roundFile.relativePath) <
      roundFile.markerCount
    ) {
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
  return {
    outcome: "confirmed",
    summaryLine: `tdd: ${markerTotal} marked test(s) confirmed red; markers removed in ${unmarkedPaths.join(", ")}`,
  };
}
