#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// `npm run test:coverage`: the unit suite under Node's built-in coverage, mapped back to
// src/**/*.ts. Node's own threshold flags are the floor; this wrapper only moves Node's
// verdict to the end of the output and adds the warning tier Node does not have.
const devpipeRoot = fileURLToPath(new URL("..", import.meta.url));

// Working numbers for now, picked by the owner and derived from nothing: below the floor
// the command fails, below the warning value it only says so. No ratchet — raise these by
// hand, never to today's totals (90.72 / 88.40 / 92.08 on 2026-12-21), which leave no headroom.
export const coverageLevels = {
  floor: { lines: 80, branches: 80, functions: 80 },
  warning: { lines: 85, branches: 85, functions: 85 },
};

// Command line only: scripts/release.mjs compiles with tsconfig.json, so a sourceMap
// there would ship .map files in release/.
export const coverageBuildArguments = ["--sourceMap"];

// The totals row the warning check reads is the spec reporter's table. Reporters named in
// an inherited NODE_OPTIONS add to the command line's, never replace them: the tdd red check
// (src/tdd/tddRedCheck.ts) already names spec on stdout there, and a second one prints every
// line twice, halving what validate's 50-line tail holds.
function reporterArguments(inheritedNodeOptions) {
  return inheritedNodeOptions.includes("--test-reporter") ? [] : ["--test-reporter=spec", "--test-reporter-destination=stdout"];
}

export function coverageTestArguments(levels, inheritedNodeOptions = "") {
  return [
    "--test",
    "--experimental-test-coverage",
    ...reporterArguments(inheritedNodeOptions),
    // With source maps on, an include glob is matched against both the dist/ url and the
    // mapped src/ path, and either glob alone leaves the table empty. The pair also drops
    // test helpers, fake CLIs copied to the temp folder, eval fixtures and the release test's compile.
    "--test-coverage-include=dist/**",
    "--test-coverage-include=src/**",
    `--test-coverage-lines=${levels.floor.lines}`,
    `--test-coverage-branches=${levels.floor.branches}`,
    `--test-coverage-functions=${levels.floor.functions}`,
    "test/**/*.test.mjs",
  ];
}

// Through NODE_OPTIONS, not a runner flag: the suite spawns dist/index.js, and only an
// inherited variable maps those children's coverage to src/. Appended, since the tdd red
// check (src/tdd/tddRedCheck.ts) restores whatever value it inherited.
export function coverageEnvironment(parentEnvironment) {
  const inheritedNodeOptions = parentEnvironment.NODE_OPTIONS ?? "";
  return { ...parentEnvironment, NODE_OPTIONS: [inheritedNodeOptions, "--enable-source-maps"].filter((option) => option !== "").join(" ") };
}

const metricColumns = [
  { metric: "lines", columnName: "line" },
  { metric: "branches", columnName: "branch" },
  { metric: "functions", columnName: "function" },
];

const ansiEscapePattern = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
// Node's own diagnostic line and nothing else: a failing test can print the same words in
// a name, an assertion message or a diff, which would name a floor that was never missed.
const thresholdDiagnosticPattern =
  /^\s*(?:ℹ\s*)?(?:Error:\s*)?(\d+(?:\.\d+)?% (?:line|branch|function) coverage does not meet threshold of \d+(?:\.\d+)?%\.)\s*$/u;
const failingTestCountPattern = /^\s*(?:ℹ\s*)?fail (\d+)\s*$/mu;

function readCoverageTotals(childOutput) {
  const totalsRow = childOutput.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/);
  if (totalsRow === null) return undefined;
  return { lines: Number(totalsRow[1]), branches: Number(totalsRow[2]), functions: Number(totalsRow[3]) };
}

// Node prints its threshold messages before the coverage table, so devpipe's validate
// report (the last 50 lines of output) would hold table rows only. The closing lines are
// printed last, on stderr, so that tail carries the verdict. A warning line keeps the
// `coverage warning: ` opening: validate reads it from a passing command as its warning outcome.
export function coverageVerdict({ childExitCode, childOutput: colouredChildOutput, coverageLevels: levels, underGithubActions }) {
  // FORCE_COLOR colours the table cells and the diagnostics even through a pipe.
  const childOutput = colouredChildOutput.replace(ansiEscapePattern, "");
  if (childExitCode !== 0) {
    const thresholdMessages = childOutput
      .split("\n")
      .map((line) => line.match(thresholdDiagnosticPattern)?.[1])
      .filter((thresholdMessage) => thresholdMessage !== undefined)
      .map((thresholdMessage) => `coverage floor: ${thresholdMessage}`);
    const failingTestCount = Number(childOutput.match(failingTestCountPattern)?.[1] ?? 0);
    if (thresholdMessages.length === 0) {
      return {
        exitCode: childExitCode,
        closingLines: [`coverage: the suite failed (exit ${childExitCode}) with no coverage floor named — see the test output above`],
      };
    }
    const failingTestsLine =
      failingTestCount > 0 ? [`coverage: ${failingTestCount} failing test(s) besides the floor — see the test output above`] : [];
    return { exitCode: childExitCode, closingLines: [...new Set(thresholdMessages), ...failingTestsLine] };
  }

  // The warning tier is a hint: an unreadable table skips it and never touches the exit code.
  const totals = readCoverageTotals(childOutput);
  if (totals === undefined) {
    // Worded as a warning line so validate reports a check that did not run.
    return { exitCode: 0, closingLines: ["coverage warning: check skipped — no 'all files' totals row found in the coverage report"] };
  }
  const closingLines = [];
  for (const { metric, columnName } of metricColumns) {
    const measured = totals[metric];
    const warningValue = levels.warning[metric];
    if (Number.isNaN(measured) || measured >= warningValue) continue;
    const warningText = `coverage warning: ${columnName} coverage ${measured.toFixed(2)}% is below the warning value ${warningValue}% (floor ${levels.floor[metric]}%) — add tests for new code`;
    closingLines.push(warningText);
    if (underGithubActions) closingLines.push(`::warning::${warningText}`);
  }
  return { exitCode: 0, closingLines };
}

// Every path sets process.exitCode and lets the process end: process.exit right after a
// write drops whatever a slow pipe reader has not taken yet, the closing lines first.
function runCoverage() {
  const buildRun = spawnSync(process.execPath, [join(devpipeRoot, "node_modules", "typescript", "bin", "tsc"), ...coverageBuildArguments], {
    cwd: devpipeRoot,
    stdio: "inherit",
  });
  if (buildRun.status !== 0) {
    console.error("coverage: the build failed; the suite was not run");
    process.exitCode = buildRun.status ?? 1;
    return;
  }

  const suiteRun = spawn(process.execPath, coverageTestArguments(coverageLevels, process.env.NODE_OPTIONS ?? ""), {
    cwd: devpipeRoot,
    env: coverageEnvironment(process.env),
    stdio: ["inherit", "pipe", "pipe"],
  });
  const stdoutChunks = [];
  const stderrChunks = [];
  suiteRun.stdout.on("data", (chunk) => {
    stdoutChunks.push(chunk);
    process.stdout.write(chunk);
  });
  suiteRun.stderr.on("data", (chunk) => {
    stderrChunks.push(chunk);
    process.stderr.write(chunk);
  });
  suiteRun.on("error", (spawnError) => {
    console.error(`coverage: the suite could not be run: ${spawnError.message}`);
    process.exitCode = 1;
  });
  suiteRun.on("close", (exitCode, signal) => {
    const childOutput = `${Buffer.concat(stdoutChunks).toString("utf8")}\n${Buffer.concat(stderrChunks).toString("utf8")}`;
    const childExitCode = exitCode ?? 1;
    if (signal !== null) console.error(`coverage: the suite was stopped by ${signal}`);
    const { exitCode: verdictExitCode, closingLines } = coverageVerdict({
      childExitCode,
      childOutput,
      coverageLevels,
      underGithubActions: process.env.GITHUB_ACTIONS === "true",
    });
    for (const closingLine of closingLines) console.error(closingLine);
    process.exitCode = verdictExitCode;
  });
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCoverage();
}
