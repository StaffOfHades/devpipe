import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));
const coverageScriptPath = "../../scripts/coverage.mjs";
const repositoryText = (...pathParts) => readFileSync(join(devpipeRoot, ...pathParts), "utf8");

const testLevels = {
  floor: { lines: 71, branches: 72, functions: 73 },
  warning: { lines: 86, branches: 87, functions: 88 },
};

// Node 24's spec reporter output when stdout is not a terminal, as the wrapper's child writes it.
const coverageTable = (lineTotal, branchTotal, functionTotal) =>
  [
    "ℹ start of coverage report",
    "ℹ ----------------------------------------------------------------------",
    "ℹ file             | line % | branch % | funcs % | uncovered lines",
    "ℹ ----------------------------------------------------------------------",
    "ℹ src              |        |          |         | ",
    "ℹ  index.ts        |  71.94 |    25.00 |   80.00 | 12-15 42-57",
    "ℹ ----------------------------------------------------------------------",
    `ℹ all files        |  ${lineTotal} |    ${branchTotal} |   ${functionTotal} | `,
    "ℹ ----------------------------------------------------------------------",
    "ℹ end of coverage report",
  ].join("\n");

const suiteSummary = (failCount) =>
  ["✔ a passing test (1.2ms)", "ℹ tests 527", "ℹ suites 0", `ℹ pass ${527 - failCount}`, `ℹ fail ${failCount}`, "ℹ duration_ms 75000"].join(
    "\n",
  );

test("the coverage levels hold a floor and a higher warning value for lines, branches and functions", async () => {
  const { coverageLevels } = await import(coverageScriptPath);
  for (const metric of ["lines", "branches", "functions"]) {
    const floor = coverageLevels.floor[metric];
    const warning = coverageLevels.warning[metric];
    assert.equal(typeof floor, "number", `${metric} floor`);
    assert.equal(typeof warning, "number", `${metric} warning value`);
    assert.ok(floor > 0 && floor < warning && warning < 100, `${metric}: 0 < floor ${floor} < warning ${warning} < 100`);
  }
});

test("the suite runs under coverage with both include globs, the whole test glob, and thresholds from the floors only", async () => {
  const { coverageTestArguments } = await import(coverageScriptPath);
  const argumentText = coverageTestArguments(testLevels).join(" ");
  assert.match(argumentText, /(^| )--test( |$)/);
  assert.match(argumentText, /--experimental-test-coverage/);
  // With source maps on, the include glob is matched against the dist url and the mapped src path;
  // either alone gives an empty table (research.md).
  assert.match(argumentText, /--test-coverage-include[= ]dist\/\*\*/);
  assert.match(argumentText, /--test-coverage-include[= ]src\/\*\*/);
  assert.match(argumentText, /test\/\*\*\/\*\.test\.mjs/);
  assert.match(argumentText, /--test-coverage-lines[= ]71\b/);
  assert.match(argumentText, /--test-coverage-branches[= ]72\b/);
  assert.match(argumentText, /--test-coverage-functions[= ]73\b/);
  assert.doesNotMatch(argumentText, /--test-coverage-\w+[= ]8[678]\b/, "a warning value is never a failing threshold");
});

test("the coverage environment appends source maps to an inherited NODE_OPTIONS and keeps every other variable", async () => {
  const { coverageEnvironment } = await import(coverageScriptPath);
  const parentEnvironment = { NODE_OPTIONS: "--max-old-space-size=4096", PATH: "/usr/bin", GITHUB_ACTIONS: "true" };
  const childEnvironment = coverageEnvironment(parentEnvironment);
  assert.equal(childEnvironment.NODE_OPTIONS, "--max-old-space-size=4096 --enable-source-maps");
  assert.equal(childEnvironment.PATH, "/usr/bin");
  assert.equal(childEnvironment.GITHUB_ACTIONS, "true");
  assert.equal(parentEnvironment.NODE_OPTIONS, "--max-old-space-size=4096", "the parent environment is left as it was");

  assert.equal(coverageEnvironment({ PATH: "/usr/bin" }).NODE_OPTIONS.trim(), "--enable-source-maps");
});

test("the coverage build asks tsc for source maps on its own command line, never through tsconfig.json", async () => {
  const { coverageBuildArguments } = await import(coverageScriptPath);
  assert.ok(coverageBuildArguments.includes("--sourceMap"), `build arguments: ${coverageBuildArguments.join(" ")}`);
  assert.ok(
    !coverageBuildArguments.some((buildArgument) => buildArgument.startsWith("--outDir")),
    "the coverage build writes dist/ like npm run build",
  );
  // scripts/release.mjs compiles with tsconfig.json: a sourceMap there would ship maps in release/.
  assert.doesNotMatch(repositoryText("tsconfig.json"), /"sourceMap"\s*:\s*true/);
});

test("a run below a floor keeps the failing exit code and closes with each threshold message, not table rows", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [
    suiteSummary(0),
    "ℹ Error: 70.10% branch coverage does not meet threshold of 72%.",
    "ℹ Error: 71.55% function coverage does not meet threshold of 73%.",
    coverageTable("90.72", "70.10", "71.55"),
  ].join("\n");
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 1,
    childOutput,
    coverageLevels: testLevels,
    underGithubActions: false,
  });

  assert.equal(exitCode, 1);
  assert.ok(
    closingLines.some((line) => /branch/.test(line) && line.includes("70.10%") && /\b72%/.test(line)),
    closingLines.join("\n"),
  );
  assert.ok(
    closingLines.some((line) => /function/.test(line) && line.includes("71.55%") && /\b73%/.test(line)),
    closingLines.join("\n"),
  );
  assert.ok(!closingLines.some((line) => line.includes("90.72")), "lines met their floor and are not named");
  assert.ok(!closingLines.some((line) => line.includes("|")), "no table row is reprinted");
});

test("a run whose tests fail keeps the failing exit code and closes with one line that names no floor", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [suiteSummary(2), coverageTable("90.72", "88.40", "92.08")].join("\n");
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 1,
    childOutput,
    coverageLevels: testLevels,
    underGithubActions: false,
  });

  assert.equal(exitCode, 1);
  assert.equal(closingLines.length, 1, closingLines.join("\n"));
  assert.doesNotMatch(closingLines[0], /does not meet threshold/);
});

test("a passing run under a warning value exits zero and closes with each such metric, its value and its warning value", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [suiteSummary(0), coverageTable("90.72", "83.90", "75.25")].join("\n");
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 0,
    childOutput,
    coverageLevels: testLevels,
    underGithubActions: false,
  });

  assert.equal(exitCode, 0, "a warning never fails the command");
  assert.ok(
    closingLines.some((line) => /branch/.test(line) && line.includes("83.90") && /\b87\b/.test(line)),
    closingLines.join("\n"),
  );
  assert.ok(
    closingLines.some((line) => /function/.test(line) && line.includes("75.25") && /\b88\b/.test(line)),
    closingLines.join("\n"),
  );
  assert.ok(!closingLines.some((line) => line.includes("90.72")), "lines at or above their warning value are not named");
  assert.ok(!closingLines.some((line) => line.startsWith("::")), "no workflow command outside GitHub Actions");
  // The opening validate reads from a passing command as its warning outcome (src/pipeline/validation.ts).
  assert.ok(
    closingLines.every((line) => line.startsWith("coverage warning: ")),
    closingLines.join("\n"),
  );
});

test("a passing run at or above every warning value exits zero and closes with no warning", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [suiteSummary(0), coverageTable("86.00", "87.00", "92.08")].join("\n");
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 0,
    childOutput,
    coverageLevels: testLevels,
    underGithubActions: false,
  });

  assert.equal(exitCode, 0);
  assert.deepEqual(closingLines, []);
});

test("under GitHub Actions each warning is also a ::warning:: annotation", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [suiteSummary(0), coverageTable("90.72", "83.90", "92.08")].join("\n");
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 0,
    childOutput,
    coverageLevels: testLevels,
    underGithubActions: true,
  });

  assert.equal(exitCode, 0);
  const annotations = closingLines.filter((line) => line.startsWith("::warning::"));
  assert.equal(annotations.length, 1, closingLines.join("\n"));
  assert.ok(/branch/.test(annotations[0]) && annotations[0].includes("83.90"), annotations[0]);
});

test("a passing run whose totals row cannot be read exits zero and closes with one line saying the warning check was skipped", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 0,
    childOutput: suiteSummary(0),
    coverageLevels: testLevels,
    underGithubActions: false,
  });

  assert.equal(exitCode, 0, "a lost hint never costs the gate");
  assert.equal(closingLines.length, 1, closingLines.join("\n"));
  assert.match(closingLines[0], /warning/i);
});

test("npm runs the coverage command through the script alone and leaves the test script as it was", () => {
  const { scripts } = JSON.parse(repositoryText("package.json"));
  // The script holds the levels and the flags (one place); npm test gains no coverage overhead.
  assert.equal(scripts["test:coverage"], "node scripts/coverage.mjs");
  assert.equal(scripts.test, 'npm run build && node --test "test/**/*.test.mjs"');
});

test("CI runs the coverage command as its own step after npm test", () => {
  const workflowLines = repositoryText(".github", "workflows", "test.yml").split("\n");
  const unitSuiteStep = workflowLines.findIndex((line) => /^\s*- run: npm test\s*$/.test(line));
  const coverageStep = workflowLines.findIndex((line) => /^\s*- run: npm run test:coverage\s*$/.test(line));
  assert.ok(unitSuiteStep >= 0, "the npm test step is kept");
  assert.ok(coverageStep > unitSuiteStep, "the coverage step follows npm test");
});

test("README, the AGENTS.md file map and the open items name the coverage command", () => {
  for (const documentPath of [["README.md"], ["AGENTS.md"], ["docs", "open-items.md"]]) {
    assert.match(repositoryText(...documentPath), /test:coverage/, documentPath.join("/"));
  }
  assert.match(repositoryText("AGENTS.md"), /`scripts\/coverage\.mjs`/, "the file map names the script");
});

test("devpipe's own validate runs the suite once, through the coverage command", () => {
  // The coverage command fails on a test failure too, so `npm test` beside it would only run the suite twice.
  // No lint command beside it: the tdd red check runs every validation command, over test files the formatter
  // has not seen and whose marker has to stay on the declaration line.
  assert.deepEqual(JSON.parse(repositoryText(".devpipe.json")).validationCommands, ["npm run test:coverage"]);
});

test("the coverage script never calls process.exit, which drops closing lines a slow pipe reader has not taken", () => {
  assert.doesNotMatch(repositoryText("scripts", "coverage.mjs"), /process\.exit\(/);
});

test("a table coloured by FORCE_COLOR is still read: the warning and the floor are named as without colour", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const coloured = (text) => text.replace(/(\d+\.\d+)/g, "\u001b[32m$1\u001b[34m");
  const passingRun = coverageVerdict({
    childExitCode: 0,
    childOutput: coloured([suiteSummary(0), coverageTable("90.72", "83.90", "92.08")].join("\n")),
    coverageLevels: testLevels,
    underGithubActions: false,
  });
  assert.equal(passingRun.closingLines.length, 1, passingRun.closingLines.join("\n"));
  assert.match(passingRun.closingLines[0], /^coverage warning: branch coverage 83\.90% /);

  const failingRun = coverageVerdict({
    childExitCode: 1,
    childOutput: coloured(
      ["ℹ Error: 70.10% branch coverage does not meet threshold of 72%.", suiteSummary(0), coverageTable("90.72", "70.10", "92.08")].join(
        "\n",
      ),
    ),
    coverageLevels: testLevels,
    underGithubActions: false,
  });
  assert.deepEqual(failingRun.closingLines, ["coverage floor: 70.10% branch coverage does not meet threshold of 72%."]);
});

test("a skipped warning check is itself a line validate reports as a warning", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const { closingLines } = coverageVerdict({
    childExitCode: 0,
    childOutput: suiteSummary(0),
    coverageLevels: testLevels,
    underGithubActions: false,
  });
  assert.match(closingLines[0], /^coverage warning: \S/);
});

test("threshold words printed by a failing test are not a missed floor", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [
    "✖ a run below a floor closes with the floor (1.2ms)",
    "  AssertionError: coverage floor: 70.10% branch coverage does not meet threshold of 72%.",
    "+   'ℹ Error: 70.10% branch coverage does not meet threshold of 72%.'",
    suiteSummary(1),
    coverageTable("90.72", "88.40", "92.08"),
  ].join("\n");
  const { exitCode, closingLines } = coverageVerdict({
    childExitCode: 1,
    childOutput,
    coverageLevels: testLevels,
    underGithubActions: false,
  });

  assert.equal(exitCode, 1);
  assert.equal(closingLines.length, 1, closingLines.join("\n"));
  assert.match(closingLines[0], /the suite failed/);
  assert.doesNotMatch(closingLines[0], /^coverage floor:/);
});

test("a run with failing tests and a missed floor closes with both", async () => {
  const { coverageVerdict } = await import(coverageScriptPath);
  const childOutput = [
    "ℹ Error: 70.10% branch coverage does not meet threshold of 72%.",
    suiteSummary(2),
    coverageTable("90.72", "70.10", "92.08"),
  ].join("\n");
  const { closingLines } = coverageVerdict({ childExitCode: 1, childOutput, coverageLevels: testLevels, underGithubActions: false });

  assert.deepEqual(closingLines, [
    "coverage floor: 70.10% branch coverage does not meet threshold of 72%.",
    "coverage: 2 failing test(s) besides the floor — see the test output above",
  ]);
});

test("reporters already named in an inherited NODE_OPTIONS are not named again, so the tdd red check's spec output prints once", async () => {
  const { coverageTestArguments } = await import(coverageScriptPath);
  const redCheckNodeOptions =
    "--test-reporter='/x/tddReporter.js' --test-reporter-destination='/tmp/results.jsonl' --test-reporter=spec --test-reporter-destination=stdout";

  assert.ok(!coverageTestArguments(testLevels, redCheckNodeOptions).some((argument) => argument.startsWith("--test-reporter")));
  for (const plainNodeOptions of [undefined, "", "--max-old-space-size=4096"]) {
    const reporterFlags = coverageTestArguments(testLevels, plainNodeOptions).filter((argument) => argument.startsWith("--test-reporter"));
    assert.deepEqual(reporterFlags, ["--test-reporter=spec", "--test-reporter-destination=stdout"]);
  }
});
