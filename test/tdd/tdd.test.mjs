import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  implementEntryHaltDecision,
  implementExitHaltDecision,
  solutionGateHaltDecision,
  tddEntryHaltDecision,
  tddExitHaltDecision,
} from "../../dist/pipeline/gates.js";
import { pipelineNodeNames } from "../../dist/pipeline/nodes.js";
import { stageSkippedAtTier } from "../../dist/pipeline/tierSkip.js";
import { runValidationNode } from "../../dist/pipeline/validation.js";
import { RunInterruptedError } from "../../dist/platform/runInterruption.js";
import { bashDenialReason, fileWriteDenialReason } from "../../dist/stage/guardrails.js";
import { pipelineStages } from "../../dist/stage/stages.js";
import { countTddMarkers, countTestDeclarations, stripTddMarkers } from "../../dist/tdd/tddMarkers.js";
import { isTddWritablePath } from "../../dist/tdd/tddPaths.js";
import {
  addedLineNumbersOfDiff,
  tddFilesChangedSinceUnmark,
  tddUnmarkCommitSubject,
  tddValidationFailures,
} from "../../dist/tdd/tddRecord.js";
import { confirmTddTestsRed } from "../../dist/tdd/tddRedCheck.js";
import { detectTestFrameworks } from "../../dist/tdd/testFrameworks.js";
import { allowed, denied } from "../helpers/guardrailAssertions.mjs";

const temporaryDirectory = (prefix = "devpipe-tdd-test-") => mkdtempSync(join(tmpdir(), prefix));

test("AC2: tdd writes only test-shaped worktree paths and only plan.md in the spec folder", () => {
  for (const relativePath of [
    "test/average.test.js",
    "src/__tests__/average.ts",
    "tests/fixtures/data.json",
    "lib/average.test.ts",
    "spec/models/user_spec.rb",
    "spec/support/helpers.rb",
    "app/models/user_spec.rb",
    "src/average.spec.ts",
    "src/average.spec.mjs",
    "src/average.devpipe_tdd_stub.js",
    "app/models/DevpipeTddStub.rb",
    "src/devpipe-tdd-stub/index.ts",
    "src/Testing/helper.ts",
  ]) {
    assert.equal(isTddWritablePath(relativePath), true, relativePath);
  }
  for (const relativePath of [
    "src/average.js",
    "app/models/user.rb",
    "README.md",
    "specs/0001-x.md",
    "src/average.specs.ts",
    "src/spec.ts",
    "src/specification/specFormat.ts",
    "package.json",
  ]) {
    assert.equal(isTddWritablePath(relativePath), false, relativePath);
  }

  const workingDirectory = temporaryDirectory("devpipe-tdd-guardrails-");
  const specDirectory = join(workingDirectory, "specs", "0001-x");
  mkdirSync(specDirectory, { recursive: true });
  mkdirSync(join(workingDirectory, ".git"));
  writeFileSync(join(workingDirectory, ".devpipe.json"), "{}\n");
  // The scope comes from the stage definition: a tdd stage given a wider one fails here on src/average.js.
  const { writeScope } = pipelineStages.find((stageDefinition) => stageDefinition.stageName === "tdd");
  const context = { stageName: "tdd", workingDirectory, specDirectory, writeScope };
  allowed(fileWriteDenialReason("specs/0001-x/plan.md", context));
  denied(fileWriteDenialReason("specs/0001-x/solution.md", context));
  denied(fileWriteDenialReason("specs/0001-x/implementation-notes.md", context));
  allowed(fileWriteDenialReason("test/average.test.js", context));
  allowed(fileWriteDenialReason(join(workingDirectory, "spec", "average_spec.rb"), context));
  denied(fileWriteDenialReason("src/average.js", context));
  denied(fileWriteDenialReason(join(tmpdir(), "test", "outside.test.js"), context));
  denied(fileWriteDenialReason(".devpipe.json", context));
  denied(fileWriteDenialReason(".git/test", context));
  assert.match(bashDenialReason("echo x > test/a.test.js", context) ?? "", /never changes the repository/);
});

test("framework detection reads package.json scripts and dependencies and Gemfile.lock", () => {
  const repositoryWith = (files) => {
    const directory = temporaryDirectory("devpipe-tdd-frameworks-");
    for (const [fileName, content] of Object.entries(files)) writeFileSync(join(directory, fileName), content);
    return directory;
  };
  const manifest = (fields) => JSON.stringify(fields);
  assert.deepEqual(detectTestFrameworks(repositoryWith({})), []);
  assert.deepEqual(
    detectTestFrameworks(repositoryWith({ "package.json": manifest({ scripts: { test: "npm run build && node --test" } }) })),
    ["node:test"],
  );
  assert.deepEqual(detectTestFrameworks(repositoryWith({ "package.json": manifest({ devDependencies: { jest: "^29.7.0" } }) })), ["jest"]);
  assert.deepEqual(detectTestFrameworks(repositoryWith({ "package.json": manifest({ devDependencies: { jest: "^26.0.0" } }) })), []);
  assert.deepEqual(
    detectTestFrameworks(repositoryWith({ "package.json": manifest({ devDependencies: { jest: "^26.0.0", "jest-circus": "^26.0.0" } }) })),
    ["jest"],
  );
  assert.deepEqual(
    detectTestFrameworks(
      repositoryWith({ "package.json": manifest({ devDependencies: { jest: "^29.0.0" }, jest: { testRunner: "jest-jasmine2" } }) }),
    ),
    [],
  );
  assert.deepEqual(detectTestFrameworks(repositoryWith({ "package.json": manifest({ devDependencies: { vitest: "^4.1.0" } }) })), [
    "vitest",
  ]);
  assert.deepEqual(detectTestFrameworks(repositoryWith({ "package.json": manifest({ scripts: { test: "mocha" } }) })), []);
  assert.deepEqual(detectTestFrameworks(repositoryWith({ "Gemfile.lock": "GEM\n  specs:\n    rspec-rails (7.0.1)\n" })), ["rspec"]);
  assert.deepEqual(detectTestFrameworks(repositoryWith({ "Gemfile.lock": "GEM\n  specs:\n    minitest (5.0)\n" })), []);
});

test("markers and declarations are counted per language; stripping touches only the given lines", () => {
  const nodeText = 'test("a", { todo: true }, async () => {});\ntest("b", { todo: true }, () => {});\nt.test("sub", () => {});\n';
  assert.equal(countTddMarkers(nodeText, "test/a.test.js"), 2);
  assert.equal(countTestDeclarations(nodeText.split("\n"), "test/a.test.js"), 2);
  const textThatLooksLikeDeclarations = [
    'test("rounds it (half up)", { todo: true }, () => {',
    "  // call it (later), or test (again)",
    '  const label = "it (still) rounds";',
    "});",
  ];
  assert.equal(countTestDeclarations(textThatLooksLikeDeclarations, "test/a.test.js"), 1);
  assert.equal(countTddMarkers(textThatLooksLikeDeclarations.join("\n"), "test/a.test.js"), 1);
  assert.equal(
    countTestDeclarations(
      ['  it("indented", { todo: true }, () => {});', "it.failing('jest', fn);", "  test ('spaced', fn);"],
      "a.spec.ts",
    ),
    3,
  );
  assert.equal(countTddMarkers('test.failing("a", () => {});\nit.fails("b", () => {});\n', "a.spec.ts"), 2);
  assert.equal(countTddMarkers('  pending("devpipe tdd")\n  pending "devpipe tdd"\n  pending("other")\n', "spec/a_spec.rb"), 2);
  assert.equal(countTestDeclarations(['  it "adds" do', "  specify { expect(1) }", '  it("x") { }', "  item = 1"], "spec/a_spec.rb"), 3);
  assert.equal(countTddMarkers("{ todo: true }", "fixtures/data.json"), 0);
  assert.equal(countTddMarkers("export const items = [{ todo: true }];\n", "test/fixtures/todos.js"), 0);
  assert.equal(stripTddMarkers("const item = { todo: true };", "test/fixtures/todos.js", new Set([1])), "const item = { todo: true };");

  assert.equal(
    stripTddMarkers(nodeText, "test/a.test.js", new Set([2])),
    'test("a", { todo: true }, async () => {});\ntest("b", () => {});\nt.test("sub", () => {});\n',
  );
  assert.equal(stripTddMarkers('test.failing("a", fn);\nit.fails("b", fn);', "a.spec.ts", new Set([1, 2])), 'test("a", fn);\nit("b", fn);');
  assert.equal(
    stripTddMarkers('it "adds" do\n  pending("devpipe tdd")\n  expect(add(1, 2)).to eq(3)\nend', "spec/a_spec.rb", new Set([1, 2, 3, 4])),
    'it "adds" do\n  expect(add(1, 2)).to eq(3)\nend',
  );
  assert.deepEqual([...addedLineNumbersOfDiff("@@ -0,0 +1,3 @@\n+a\n+b\n+c\n@@ -10 +12 @@\n-x\n+y\n@@ -20,2 +24,0 @@\n")], [1, 2, 3, 12]);
});

function gitIn(directory, ...gitArguments) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: directory, stdio: "pipe" })
    .toString()
    .trim();
}

// A node:test target with one pre-existing todo test the check must never count or strip.
function nodeTestRepository() {
  const repositoryDirectory = temporaryDirectory("devpipe-tdd-repo-");
  mkdirSync(join(repositoryDirectory, "src"));
  mkdirSync(join(repositoryDirectory, "test"));
  writeFileSync(join(repositoryDirectory, "package.json"), JSON.stringify({ type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: ["node --test"] }));
  writeFileSync(join(repositoryDirectory, "src", "calculator.js"), "export const add = (left, right) => left + right;\n");
  writeFileSync(
    join(repositoryDirectory, "test", "calculator.test.js"),
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/calculator.js";\n\n' +
      'test("add sums", () => {\n  assert.equal(add(2, 3), 5);\n});\n\ntest("someday", { todo: true }, () => {\n  assert.fail("not yet");\n});\n',
  );
  gitIn(repositoryDirectory, "init", "--quiet");
  gitIn(repositoryDirectory, "add", "-A");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "baseline");
  const specDirectory = join(repositoryDirectory, "specs", "0001-average");
  mkdirSync(specDirectory, { recursive: true });
  writeFileSync(join(specDirectory, "base-commit.md"), `BASE-COMMIT: ${gitIn(repositoryDirectory, "rev-parse", "HEAD")}\n`);
  writeFileSync(join(repositoryDirectory, ".gitignore"), "specs/\n");
  gitIn(repositoryDirectory, "add", ".gitignore");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "ignore specs");
  return { repositoryDirectory, specDirectory, baseCommitSha: gitIn(repositoryDirectory, "rev-parse", "HEAD~1") };
}

function tddCheckpoint(repositoryDirectory, relativePath, content) {
  writeFileSync(join(repositoryDirectory, relativePath), content);
  gitIn(repositoryDirectory, "add", "--", relativePath);
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", `agent(tdd): checkpoint ${relativePath}`);
}

const averageTests =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nconst averageModulePath = "../src/average.js";\n\n' +
  'test("average of three numbers", { todo: true }, async () => {\n  const { average } = await import(averageModulePath);\n  assert.equal(average([2, 4, 6]), 4);\n});\n';
const appendedCalculatorTest =
  '\ntest("add of negatives", { todo: true }, async () => {\n  const { subtractAll } = await import("../src/" + "calculator.js");\n  assert.equal(subtractAll(5, 2), 3);\n});\n';

test("AC2a: the red check confirms marked failures, removes tdd's markers only, and commits the unmark", () => {
  const { repositoryDirectory, specDirectory, baseCommitSha } = nodeTestRepository();
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  const existingTestPath = join(repositoryDirectory, "test", "calculator.test.js");
  tddCheckpoint(repositoryDirectory, "test/calculator.test.js", readFileSync(existingTestPath, "utf8") + appendedCalculatorTest);
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), [
    "FAILED: 1 tdd expected-failure marker(s) remain in test/average.test.js",
    "FAILED: 1 tdd expected-failure marker(s) remain in test/calculator.test.js",
  ]);

  assert.equal(implementEntryHaltDecision(repositoryDirectory, specDirectory), undefined);
  assert.equal(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
  assert.doesNotMatch(readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8"), /todo/);
  const calculatorTests = readFileSync(existingTestPath, "utf8");
  assert.match(calculatorTests, /test\("someday", \{ todo: true \}/);
  assert.match(calculatorTests, /test\("add of negatives", async/);
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), []);
  assert.equal(implementEntryHaltDecision(repositoryDirectory, specDirectory), undefined, "a second entry is a no-op");

  assert.equal(runValidationNode(repositoryDirectory, baseCommitSha).passed, false);
  writeFileSync(
    join(repositoryDirectory, "src", "average.js"),
    "export const average = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;\n",
  );
  writeFileSync(
    join(repositoryDirectory, "src", "calculator.js"),
    "export const add = (left, right) => left + right;\nexport const subtractAll = (left, right) => left - right;\n",
  );
  assert.equal(runValidationNode(repositoryDirectory, baseCommitSha).passed, true);
  assert.deepEqual(tddFilesChangedSinceUnmark(repositoryDirectory, baseCommitSha), []);
  writeFileSync(join(repositoryDirectory, "test", "average.test.js"), averageTests.replace("[2, 4, 6]), 4", "[2, 4]), 3"));
  assert.deepEqual(tddFilesChangedSinceUnmark(repositoryDirectory, baseCommitSha), ["test/average.test.js"]);
});

test("AC2a: a marked test that passes before implement halts at tdd and nothing is unmarked", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  tddCheckpoint(
    repositoryDirectory,
    "test/early.test.js",
    'import { test } from "node:test";\n\ntest("already green", { todo: true }, () => {});\n',
  );
  const haltDecision = implementEntryHaltDecision(repositoryDirectory, specDirectory);
  assert.equal(haltDecision.resumeNode, "tdd");
  assert.match(haltDecision.haltReason, /^tdd red check:/);
  assert.ok(
    haltDecision.detailLines.some((line) => /"already green" \(test\/early\.test\.js:3\) passes before implement/.test(line)),
    haltDecision.detailLines.join("\n"),
  );
  assert.notEqual(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
  assert.match(readFileSync(join(repositoryDirectory, "test", "early.test.js"), "utf8"), /todo: true/);
});

test("AC2a: a test-free helper tdd adds under test/ is not judged a tdd test; one that throws on load still halts", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  mkdirSync(join(repositoryDirectory, "test", "helpers"));
  tddCheckpoint(repositoryDirectory, "test/helpers/fixture.mjs", "export const fixtureNumbers = [2, 4, 6];\n");
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  assert.equal(implementEntryHaltDecision(repositoryDirectory, specDirectory), undefined);
  assert.equal(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);

  const throwingHelper = nodeTestRepository();
  mkdirSync(join(throwingHelper.repositoryDirectory, "test", "helpers"));
  tddCheckpoint(throwingHelper.repositoryDirectory, "test/helpers/fixture.mjs", 'throw new Error("broken helper");\n');
  tddCheckpoint(throwingHelper.repositoryDirectory, "test/average.test.js", averageTests);
  const haltDecision = implementEntryHaltDecision(throwingHelper.repositoryDirectory, throwingHelper.specDirectory);
  assert.match(
    haltDecision.detailLines.join("\n"),
    /"test\/helpers\/fixture\.mjs" \(test\/helpers\/fixture\.mjs:1\) fails and is not a tdd test/,
  );
});

test("AC2a: an unmarked test, a placeholder import, or another failing test halts", () => {
  const unmarked = nodeTestRepository();
  tddCheckpoint(
    unmarked.repositoryDirectory,
    "test/unmarked.test.js",
    'import { test } from "node:test";\n\ntest("no marker", async () => {});\n',
  );
  assert.match(
    implementEntryHaltDecision(unmarked.repositoryDirectory, unmarked.specDirectory).detailLines.join("\n"),
    /1 tests added but only 0 carry/,
  );

  const placeholderImport = nodeTestRepository();
  tddCheckpoint(
    placeholderImport.repositoryDirectory,
    "test/stubbed.test.js",
    'import { test } from "node:test";\n\ntest("x", { todo: true }, async () => { await import("../src/average.devpipe_tdd_stub.js"); });\n',
  );
  assert.match(
    implementEntryHaltDecision(placeholderImport.repositoryDirectory, placeholderImport.specDirectory).detailLines.join("\n"),
    /placeholder/,
  );

  const otherFailure = nodeTestRepository();
  writeFileSync(join(otherFailure.repositoryDirectory, "src", "calculator.js"), "export const add = () => 0;\n");
  tddCheckpoint(otherFailure.repositoryDirectory, "test/average.test.js", averageTests);
  const haltDecision = implementEntryHaltDecision(otherFailure.repositoryDirectory, otherFailure.specDirectory);
  assert.match(haltDecision.detailLines.join("\n"), /"add sums" \(test\/calculator\.test\.js:5\) fails and is not a tdd test/);
});

// Runs node --test as the red check's runner would. The fake runner marks the marked run with
// its own variable: devpipe's red check runs this suite with the reporter injected, so the
// ambient NODE_OPTIONS cannot tell the nested runs apart.
function nodeTestSuiteRunner(repositoryDirectory, runLabels = []) {
  return (extraEnvironment, runLabel) => {
    runLabels.push(runLabel);
    const environment = { ...process.env, ...extraEnvironment, TDD_FAKE_RUNNER_MARKED_RUN: runLabel.endsWith("(marked)") ? "1" : "" };
    delete environment.NODE_TEST_CONTEXT;
    try {
      execFileSync("node", ["--test"], { cwd: repositoryDirectory, stdio: "pipe", env: environment });
      return { passed: true, failureReport: "" };
    } catch {
      return { passed: false, failureReport: "failed" };
    }
  };
}

test("AC2a: tests still green with markers removed have their markers restored and halt", () => {
  const { repositoryDirectory, specDirectory, baseCommitSha } = nodeTestRepository();
  const runSensitiveTest =
    'import { test } from "node:test";\n\ntest("vacuous", { todo: true }, () => {\n  if (process.env.TDD_FAKE_RUNNER_MARKED_RUN === "1") throw new Error("marked run");\n});\n';
  tddCheckpoint(repositoryDirectory, "test/vacuous.test.js", runSensitiveTest);
  const runLabels = [];
  const outcome = confirmTddTestsRed(
    repositoryDirectory,
    baseCommitSha,
    ["node:test"],
    nodeTestSuiteRunner(repositoryDirectory, runLabels),
  );
  assert.deepEqual(runLabels, ["tdd red check (marked)", "tdd red check (unmarked)"]);
  assert.equal(outcome.outcome, "halt");
  assert.match(outcome.haltReason, /pass with their markers removed/);
  assert.equal(readFileSync(join(repositoryDirectory, "test", "vacuous.test.js"), "utf8"), runSensitiveTest);
  assert.notEqual(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
  assert.equal(implementEntryHaltDecision(repositoryDirectory, specDirectory).resumeNode, "tdd");
});

test("AC2a: an interrupt during the unmarked run restores the markers on disk and rethrows", () => {
  const { repositoryDirectory, baseCommitSha } = nodeTestRepository();
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  const runMarkedSuite = nodeTestSuiteRunner(repositoryDirectory);
  const interruption = new RunInterruptedError("SIGINT", "tdd red check (unmarked)");
  assert.throws(
    () =>
      confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], (extraEnvironment, runLabel, expectedResult) => {
        if (runLabel.endsWith("(unmarked)")) throw interruption;
        return runMarkedSuite(extraEnvironment, runLabel, expectedResult);
      }),
    (error) => error === interruption,
  );
  assert.equal(readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8"), averageTests);
  assert.notEqual(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
});

// node:test reports a todo test whose assertions sit in subtests as pass: a todo subtest's
// failure never fails its parent.
const averageTestsInSubtests =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nconst averageModulePath = "../src/average.js";\n\n' +
  'test("average", { todo: true }, async (t) => {\n  await t.test("of three numbers", async () => {\n    const { average } = await import(averageModulePath);\n' +
  '    assert.equal(average([2, 4, 6]), 4);\n  });\n  await t.test("of one number", async () => {\n    const { average } = await import(averageModulePath);\n' +
  "    assert.equal(average([5]), 5);\n  });\n});\n";

test("AC2a: a marked test is red through its failing subtests, counted once; all-green subtests halt on the parent", () => {
  const confirmed = nodeTestRepository();
  tddCheckpoint(confirmed.repositoryDirectory, "test/average.test.js", averageTestsInSubtests);
  const confirmedOutcome = confirmTddTestsRed(
    confirmed.repositoryDirectory,
    confirmed.baseCommitSha,
    ["node:test"],
    nodeTestSuiteRunner(confirmed.repositoryDirectory),
  );
  assert.equal(confirmedOutcome.outcome, "confirmed", confirmedOutcome.detailLines?.join("\n"));
  assert.match(confirmedOutcome.summaryLine, /^tdd: 1 marked test\(s\) confirmed red/);
  assert.equal(
    readFileSync(join(confirmed.repositoryDirectory, "test", "average.test.js"), "utf8"),
    averageTestsInSubtests.replace("{ todo: true }, ", ""),
  );

  const greenSubtests = nodeTestRepository();
  tddCheckpoint(
    greenSubtests.repositoryDirectory,
    "test/green.test.js",
    'import { test } from "node:test";\n\ntest("green parent", { todo: true }, async (t) => {\n  await t.test("green child", () => {});\n});\n',
  );
  const greenDetail = implementEntryHaltDecision(greenSubtests.repositoryDirectory, greenSubtests.specDirectory).detailLines.join("\n");
  assert.match(greenDetail, /"green parent" \(test\/green\.test\.js:3\) passes before implement/);
  assert.doesNotMatch(greenDetail, /green child/);

  // Two failing subtests of one marked test must not stand in for a second marked test that
  // the runner never collected.
  const uncollected = nodeTestRepository();
  tddCheckpoint(uncollected.repositoryDirectory, "test/average.test.js", averageTestsInSubtests);
  tddCheckpoint(uncollected.repositoryDirectory, "test/median.test.js", averageTests.replaceAll("average", "median"));
  const averageTestPath = join(uncollected.repositoryDirectory, "test", "average.test.js");
  const resultLine = (name, line, nesting, outcome) =>
    JSON.stringify({ outcome, name, file: averageTestPath, line, nesting, todo: true, skip: false, suite: false });
  const uncollectedOutcome = confirmTddTestsRed(
    uncollected.repositoryDirectory,
    uncollected.baseCommitSha,
    ["node:test"],
    (extraEnvironment) => {
      const resultsPath = /--test-reporter-destination="((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.NODE_OPTIONS)[1];
      writeFileSync(
        resultsPath,
        [
          resultLine("of three numbers", 6, 1, "fail"),
          resultLine("of one number", 10, 1, "fail"),
          resultLine("average", 5, 0, "pass"),
        ].join("\n") + "\n",
      );
      return { passed: true, failureReport: "" };
    },
  );
  assert.equal(uncollectedOutcome.outcome, "halt");
  assert.deepEqual(uncollectedOutcome.detailLines, [
    "only 1 of 2 marked node:test tests were reported — the rest were not collected or not run",
  ]);
});

test("AC2a: a todo marker on a subtest halts statically, naming the cause", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  tddCheckpoint(
    repositoryDirectory,
    "test/marked-subtest.test.js",
    'import { test } from "node:test";\n\ntest("parent", { todo: true }, async (t) => {\n' +
      '  await t.test("child", { todo: true }, () => {\n    throw new Error("missing");\n  });\n});\n',
  );
  const haltDecision = implementEntryHaltDecision(repositoryDirectory, specDirectory);
  assert.equal(haltDecision.haltReason, "tdd red check: tdd tests break the marker rules");
  assert.equal(
    haltDecision.detailLines[0],
    "test/marked-subtest.test.js: a subtest carries { todo: true } — mark only the test that declares it; its subtests inherit the marker",
  );
  assert.doesNotMatch(haltDecision.detailLines.join("\n"), /carry an expected-failure marker|passes before implement/);
  assert.match(readFileSync(join(repositoryDirectory, "test", "marked-subtest.test.js"), "utf8"), /"child", \{ todo: true \}/);

  const subtestCallInTestName = nodeTestRepository();
  tddCheckpoint(
    subtestCallInTestName.repositoryDirectory,
    "test/named.test.js",
    'import { test } from "node:test";\n\ntest("wraps t.test(x)", { todo: true }, async () => {\n  await import("../src/" + "missing.js");\n});\n',
  );
  assert.equal(implementEntryHaltDecision(subtestCallInTestName.repositoryDirectory, subtestCallInTestName.specDirectory), undefined);
});

const medianTestHeader =
  'import { describe, test } from "node:test";\nimport assert from "node:assert/strict";\nconst medianModulePath = "../src/median.js";\n\n';
const medianTestBody = "async () => {\n  const { median } = await import(medianModulePath);\n  assert.equal(median([1, 2, 9]), 2);\n}";
const strayMarkerHalt = (lineNumber) =>
  `test/median.test.js (line ${lineNumber}): { todo: true } outside a test declaration, where code cannot remove it — ` +
  'declare the test as test("name", { todo: true }, …) opening its own line; spell test data of that shape another way';
const strayMarkerFailure = (relativePath, lineNumber) =>
  `FAILED: { todo: true } outside a test declaration remains in ${relativePath} (line ${lineNumber}) — remove the marker; spell test data of that shape another way`;

test("AC2a and AC2b: { todo: true } on a line that does not open with the declaration halts beside a canonical test and fails validate", () => {
  const medianTestForms = {
    "await test(": { text: `${medianTestHeader}await test("median of three", { todo: true }, ${medianTestBody});\n`, lineNumber: 5 },
    "same-line describe(": {
      text: `${medianTestHeader}describe("median", () => test("of three", { todo: true }, ${medianTestBody}));\n`,
      lineNumber: 5,
    },
    "options on their own line": {
      text: `${medianTestHeader}await test(\n  "median of three",\n  { todo: true },\n  ${medianTestBody},\n);\n`,
      lineNumber: 7,
    },
  };
  for (const [formName, { text, lineNumber }] of Object.entries(medianTestForms)) {
    const { repositoryDirectory, specDirectory, baseCommitSha } = nodeTestRepository();
    tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
    tddCheckpoint(repositoryDirectory, "test/median.test.js", text);
    const haltDecision = implementEntryHaltDecision(repositoryDirectory, specDirectory);
    assert.equal(haltDecision.haltReason, "tdd red check: tdd tests break the marker rules", formName);
    assert.deepEqual(haltDecision.detailLines.slice(0, 1), [strayMarkerHalt(lineNumber)], formName);
    assert.equal(
      readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8"),
      averageTests,
      `${formName}: nothing is unmarked`,
    );
    assert.notEqual(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject, formName);

    // The state the gate must never let through: the canonical test unmarked and implemented,
    // the other one still todo and still failing while the suite exits 0.
    tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests.replace("{ todo: true }, ", ""));
    writeFileSync(
      join(repositoryDirectory, "src", "average.js"),
      "export const average = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;\n",
    );
    assert.deepEqual(
      tddValidationFailures(repositoryDirectory, baseCommitSha),
      [strayMarkerFailure("test/median.test.js", lineNumber)],
      formName,
    );
    const validation = runValidationNode(repositoryDirectory, baseCommitSha);
    assert.equal(validation.passed, false, formName);
    assert.match(validation.failureReport, /\{ todo: true \} outside a test declaration remains in test\/median\.test\.js/, formName);
  }
});

test("AC2a and AC2b: test data shaped like the marker is refused on tdd's lines, and left alone on lines tdd did not add", () => {
  const { repositoryDirectory, specDirectory, baseCommitSha } = nodeTestRepository();
  mkdirSync(join(repositoryDirectory, "test", "fixtures"));
  writeFileSync(join(repositoryDirectory, "test", "fixtures", "existing.js"), "export const existingItems = [{ todo: true }];\n");
  gitIn(repositoryDirectory, "add", "-A");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "fixture data the project already had");
  tddCheckpoint(
    repositoryDirectory,
    "test/fixtures/existing.js",
    "export const existingItems = [{ todo: true }];\nexport const moreItems = [{ done: true }];\n",
  );
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), [
    "FAILED: 1 tdd expected-failure marker(s) remain in test/average.test.js",
  ]);

  tddCheckpoint(repositoryDirectory, "test/fixtures/todos.js", "export const items = [\n  { todo: true },\n];\n");
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha).slice(1), [strayMarkerFailure("test/fixtures/todos.js", 2)]);
  const haltDecision = implementEntryHaltDecision(repositoryDirectory, specDirectory);
  assert.equal(haltDecision.haltReason, "tdd red check: tdd tests break the marker rules");
  assert.match(haltDecision.detailLines.join("\n"), /^test\/fixtures\/todos\.js \(line 2\): \{ todo: true \} outside a test declaration/);
});

test("AC2a: a tdd test the runner reports todo in a form code cannot strip halts, though no marker literal shows", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  tddCheckpoint(
    repositoryDirectory,
    "test/median.test.js",
    `${medianTestHeader}await test.todo("shorthand", ${medianTestBody});\n\nconst heldOptions = { todo: 1 === 1 };\nawait test("held options", heldOptions, ${medianTestBody});\n`,
  );
  const haltDecision = implementEntryHaltDecision(repositoryDirectory, specDirectory);
  assert.equal(haltDecision.haltReason, "tdd red check: the suite is not red-by-marker: a tdd test passes early or something else fails");
  assert.deepEqual(haltDecision.detailLines.slice(0, -1), [
    '"shorthand" (test/median.test.js:5) is todo in a form code cannot remove — declare the test as test("name", { todo: true }, …) opening its own line',
    '"held options" (test/median.test.js:11) is todo in a form code cannot remove — declare the test as test("name", { todo: true }, …) opening its own line',
  ]);
  assert.equal(readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8"), averageTests);
  assert.notEqual(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);

  // Its own marker is canonical and would be stripped; the suite's todo would still cover it.
  const todoSuite = nodeTestRepository();
  tddCheckpoint(todoSuite.repositoryDirectory, "test/average.test.js", averageTests);
  const suiteTests = `${medianTestHeader}describe.todo("median", () => {\n  test("of three", { todo: true }, ${medianTestBody});\n});\n`;
  tddCheckpoint(todoSuite.repositoryDirectory, "test/median.test.js", suiteTests);
  const todoSuiteHalt = implementEntryHaltDecision(todoSuite.repositoryDirectory, todoSuite.specDirectory);
  assert.deepEqual(todoSuiteHalt.detailLines.slice(0, -1), [
    '"of three" (test/median.test.js:6) is todo through the suite around it, which code cannot remove — mark each test, never a suite, and add no test to a suite that is already todo',
  ]);
  assert.equal(readFileSync(join(todoSuite.repositoryDirectory, "test", "median.test.js"), "utf8"), suiteTests);
  assert.notEqual(gitIn(todoSuite.repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
});

test("AC2a: a marked test declared in a loop is one marker, confirmed once however many cases report", () => {
  const loopedTests =
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nconst averageModulePath = "../src/average.js";\n\n' +
    "for (const [numbers, expected] of [[[2, 4, 6], 4], [[5], 5], [[1, 2], 1.5]]) {\n" +
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the string is the source of a test file, template literal included
    "  test(`average of ${numbers}`, { todo: true }, async () => {\n    const { average } = await import(averageModulePath);\n    assert.equal(average(numbers), expected);\n  });\n}\n";
  const confirmed = nodeTestRepository();
  tddCheckpoint(confirmed.repositoryDirectory, "test/average.test.js", loopedTests);
  const confirmedOutcome = confirmTddTestsRed(
    confirmed.repositoryDirectory,
    confirmed.baseCommitSha,
    ["node:test"],
    nodeTestSuiteRunner(confirmed.repositoryDirectory),
  );
  assert.equal(confirmedOutcome.outcome, "confirmed", confirmedOutcome.detailLines?.join("\n"));
  assert.match(confirmedOutcome.summaryLine, /^tdd: 1 marked test\(s\) confirmed red/);
  assert.equal(
    readFileSync(join(confirmed.repositoryDirectory, "test", "average.test.js"), "utf8"),
    loopedTests.replace("{ todo: true }, ", ""),
  );

  // Three failing cases of one declaration must not stand in for a second marked test that the
  // runner never collected.
  const uncollected = nodeTestRepository();
  tddCheckpoint(uncollected.repositoryDirectory, "test/average.test.js", loopedTests);
  tddCheckpoint(uncollected.repositoryDirectory, "test/median.test.js", averageTests.replaceAll("average", "median"));
  const loopedTestPath = join(uncollected.repositoryDirectory, "test", "average.test.js");
  const caseResultLine = (name) =>
    JSON.stringify({ outcome: "fail", name, file: loopedTestPath, line: 6, nesting: 0, todo: true, skip: false, suite: false });
  const uncollectedOutcome = confirmTddTestsRed(
    uncollected.repositoryDirectory,
    uncollected.baseCommitSha,
    ["node:test"],
    (extraEnvironment) => {
      const resultsPath = /--test-reporter-destination="((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.NODE_OPTIONS)[1];
      writeFileSync(resultsPath, ["average of 2,4,6", "average of 5", "average of 1,2"].map(caseResultLine).join("\n") + "\n");
      return { passed: true, failureReport: "" };
    },
  );
  assert.equal(uncollectedOutcome.outcome, "halt");
  assert.deepEqual(uncollectedOutcome.detailLines, [
    "only 1 of 2 marked node:test tests were reported — the rest were not collected or not run",
  ]);
});

test("AC2a: a suite test that runs its own node --test leaves the red check's results alone", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  const innerRepository = temporaryDirectory("devpipe-tdd-inner-");
  writeFileSync(
    join(innerRepository, "inner.test.mjs"),
    'import { test } from "node:test";\n\ntest("inner failure", () => {\n  throw new Error("inner");\n});\n',
  );
  writeFileSync(
    join(repositoryDirectory, "test", "nested.test.js"),
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { spawnSync } from "node:child_process";\n\n' +
      'test("runs a nested suite", () => {\n  const environment = { ...process.env };\n  delete environment.NODE_TEST_CONTEXT;\n' +
      `  const nested = spawnSync("node", ["--test"], { cwd: ${JSON.stringify(innerRepository)}, env: environment });\n` +
      "  assert.notEqual(nested.status, 0);\n});\n",
  );
  gitIn(repositoryDirectory, "add", "test/nested.test.js");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "a project test that spawns node --test");
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  const haltDecision = implementEntryHaltDecision(repositoryDirectory, specDirectory);
  assert.equal(haltDecision, undefined, haltDecision?.detailLines.join("\n"));
  assert.equal(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
});

test("AC2a: a node:test results file another process wrote into halts with the line named", () => {
  const { repositoryDirectory, baseCommitSha } = nodeTestRepository();
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], (extraEnvironment) => {
    assert.equal(extraEnvironment.DEVPIPE_TDD_INHERITED_NODE_OPTIONS, process.env.NODE_OPTIONS ?? "");
    const resultsPath = /--test-reporter-destination="((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.NODE_OPTIONS)[1];
    writeFileSync(resultsPath, '{"outcome":"fail","name":"x"}\n{"outcome":"pa\n');
    return { passed: true, failureReport: "" };
  });
  assert.equal(outcome.outcome, "halt");
  assert.match(outcome.detailLines.join("\n"), /line 2, is not JSON/);
  assert.match(readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8"), /todo: true/);
});

const averageSpec =
  'require "average"\n\nRSpec.describe "average" do\n  it "averages three numbers" do\n    pending("devpipe tdd")\n    expect(Average.of([2, 4, 6])).to eq(4)\n  end\nend\n';

function rspecRepositoryWithTddSpec(tddSpecText = averageSpec) {
  const repositoryDirectory = temporaryDirectory("devpipe-tdd-rspec-");
  mkdirSync(join(repositoryDirectory, "spec"));
  writeFileSync(join(repositoryDirectory, "Gemfile.lock"), "GEM\n  specs:\n    rspec-rails (7.0.1)\n");
  writeFileSync(
    join(repositoryDirectory, "spec", "calculator_spec.rb"),
    'RSpec.describe "calculator" do\n  it "adds" do\n    expect(1 + 1).to eq(2)\n  end\nend\n',
  );
  gitIn(repositoryDirectory, "init", "--quiet");
  gitIn(repositoryDirectory, "add", "-A");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "baseline");
  const baseCommitSha = gitIn(repositoryDirectory, "rev-parse", "HEAD");
  tddCheckpoint(repositoryDirectory, "spec/average_spec.rb", tddSpecText);
  return { repositoryDirectory, baseCommitSha };
}

// Stands in for `bundle exec rspec`: writes the JSON results where SPEC_OPTS points, so the
// RSpec path is exercised without Ruby. The unmarked run always fails, as a red suite does.
function fakeRspecRunner(markedRunResults, markedRunPassed = true) {
  return (extraEnvironment, runLabel) => {
    if (runLabel.endsWith("(unmarked)")) return { passed: false, failureReport: "1 example, 1 failure" };
    assert.match(extraEnvironment.SPEC_OPTS, /--format progress --format json --out "/);
    assert.equal(extraEnvironment.NODE_OPTIONS, undefined);
    const resultsPath = /--out "((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.SPEC_OPTS)[1];
    if (markedRunResults !== undefined) writeFileSync(resultsPath, markedRunResults);
    return { passed: markedRunPassed, failureReport: markedRunPassed ? "" : "1 example, 1 failure" };
  };
}

// RSpec's JSON formatter writes the reason beside every pending example, skipped ones included.
const rspecExample = (filePath, lineNumber, status, pendingMessage = status === "pending" ? "devpipe tdd" : null) => ({
  file_path: filePath,
  line_number: lineNumber,
  status,
  pending_message: pendingMessage,
  full_description: `${filePath}:${lineNumber}`,
});
const rspecResults = (...examples) => JSON.stringify({ examples });

test("AC2a on RSpec: tdd's examples must all be pending and every other example must not fail", () => {
  const confirmed = rspecRepositoryWithTddSpec();
  const confirmedOutcome = confirmTddTestsRed(
    confirmed.repositoryDirectory,
    confirmed.baseCommitSha,
    ["rspec"],
    fakeRspecRunner(
      rspecResults(rspecExample("./spec/calculator_spec.rb", 2, "passed"), rspecExample("./spec/average_spec.rb", 4, "pending")),
    ),
  );
  assert.equal(confirmedOutcome.outcome, "confirmed");
  assert.equal(gitIn(confirmed.repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
  assert.equal(
    readFileSync(join(confirmed.repositoryDirectory, "spec", "average_spec.rb"), "utf8"),
    averageSpec.replace('    pending("devpipe tdd")\n', ""),
  );

  const haltDetail = (markedRunResults, markedRunPassed) => {
    const { repositoryDirectory, baseCommitSha } = rspecRepositoryWithTddSpec();
    const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["rspec"], fakeRspecRunner(markedRunResults, markedRunPassed));
    assert.equal(outcome.outcome, "halt");
    assert.equal(readFileSync(join(repositoryDirectory, "spec", "average_spec.rb"), "utf8"), averageSpec);
    return outcome.detailLines.join("\n");
  };
  assert.match(
    haltDetail(rspecResults(rspecExample("./spec/average_spec.rb", 4, "failed")), false),
    /average_spec\.rb:4\) passes before implement/,
  );
  assert.match(
    haltDetail(
      rspecResults(rspecExample("./spec/average_spec.rb", 4, "pending"), rspecExample("./spec/calculator_spec.rb", 2, "failed")),
      false,
    ),
    /calculator_spec\.rb:2\) fails and is not a tdd test/,
  );
  assert.match(
    haltDetail(rspecResults(rspecExample("./spec/calculator_spec.rb", 2, "passed"))),
    /only 0 of 1 pending RSpec examples reported in spec\/average_spec\.rb/,
  );
  assert.match(haltDetail(undefined), /RSpec wrote no JSON results/);
  assert.match(haltDetail('{"examples": ['), /RSpec JSON results are unreadable/);
});

// Each form leaves the example pending in RSpec's results though its body never runs. Beside a
// canonical example the unmarked run still fails, so only the reason can refuse them.
const rspecSpecHeader =
  'RSpec.describe "average" do\n  it "averages three numbers" do\n    pending("devpipe tdd")\n    expect(Average.of([2, 4, 6])).to eq(4)\n  end\n';
const rspecMarkedBody = '    pending("devpipe tdd")\n    expect(Average.of([5])).to eq(5)\n  end\n';
const rspecAdvice = `write pending("devpipe tdd") as the example's first statement and name the reason nowhere else`;
const skippedExampleHalt = (lineNumber, pendingMessage) =>
  `"./spec/average_spec.rb:${lineNumber}" (spec/average_spec.rb:${lineNumber}) is pending as "${pendingMessage}", not under tdd's marker — ` +
  `a skipped example never runs, and code removes only its own marker; ${rspecAdvice}`;

function rspecRedCheck(tddSpecText, ...examples) {
  const { repositoryDirectory, baseCommitSha } = rspecRepositoryWithTddSpec(tddSpecText);
  const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["rspec"], fakeRspecRunner(rspecResults(...examples)));
  if (outcome.outcome === "halt") {
    assert.equal(readFileSync(join(repositoryDirectory, "spec", "average_spec.rb"), "utf8"), tddSpecText, "nothing is unmarked");
    assert.notEqual(gitIn(repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);
  }
  return { ...outcome, repositoryDirectory, baseCommitSha };
}

test("AC2a on RSpec: a skipped example is never a confirmed tdd test, though RSpec reports it pending", () => {
  const confirmedTddExample = rspecExample("./spec/average_spec.rb", 2, "pending");
  const skippedForms = {
    xit: {
      text: `${rspecSpecHeader}  xit "averages one number" do\n${rspecMarkedBody}end\n`,
      lineNumber: 6,
      pendingMessage: "Temporarily skipped with xit",
    },
    "skip metadata": {
      text: `${rspecSpecHeader}  it "averages one number", :skip do\n${rspecMarkedBody}end\n`,
      lineNumber: 6,
      pendingMessage: "No reason given",
    },
    "pending example alias": {
      text: `${rspecSpecHeader}  pending "averages one number" do\n${rspecMarkedBody}end\n`,
      lineNumber: 6,
      pendingMessage: "No reason given",
    },
    xdescribe: {
      text: `${rspecSpecHeader}end\n\nRSpec.xdescribe "average of one" do\n  it "averages one number" do\n${rspecMarkedBody}end\n`,
      lineNumber: 9,
      pendingMessage: "Temporarily skipped with xdescribe",
    },
  };
  for (const [formName, { text, lineNumber, pendingMessage }] of Object.entries(skippedForms)) {
    const outcome = rspecRedCheck(text, confirmedTddExample, rspecExample("./spec/average_spec.rb", lineNumber, "pending", pendingMessage));
    assert.equal(outcome.outcome, "halt", formName);
    assert.equal(outcome.haltReason, "the suite is not red-by-marker: a tdd test passes early or something else fails", formName);
    assert.deepEqual(outcome.detailLines, [skippedExampleHalt(lineNumber, pendingMessage)], formName);
  }

  const missingReason = rspecRedCheck(averageSpec, { ...rspecExample("./spec/average_spec.rb", 4, "pending"), pending_message: undefined });
  assert.deepEqual(missingReason.detailLines, [skippedExampleHalt(4, "no reason given")]);

  // An x-prefixed example with no marker of its own never reaches the suite run.
  const unmarkedSkip = rspecRedCheck(
    `${rspecSpecHeader}  xit "averages one number" do\n    expect(Average.of([5])).to eq(5)\n  end\nend\n`,
    confirmedTddExample,
  );
  assert.equal(unmarkedSkip.haltReason, "tdd tests break the marker rules");
  assert.deepEqual(unmarkedSkip.detailLines, ["spec/average_spec.rb: 2 tests added but only 1 carry an expected-failure marker"]);
});

test("AC2a on RSpec: tdd's reason outside the pending statement halts statically — a skip carrying it would read as confirmed", () => {
  const forgedForms = {
    "skip statement": {
      text: `${rspecSpecHeader}  it "averages one number" do\n    skip("devpipe tdd")\n${rspecMarkedBody}end\n`,
      lineNumber: 7,
    },
    "skip metadata": {
      text: `${rspecSpecHeader}  it "averages one number", skip: "devpipe tdd" do\n${rspecMarkedBody}end\n`,
      lineNumber: 6,
    },
    "pending metadata": {
      text: `${rspecSpecHeader}  it "averages one number", pending: 'devpipe tdd' do\n${rspecMarkedBody}end\n`,
      lineNumber: 6,
    },
  };
  for (const [formName, { text, lineNumber }] of Object.entries(forgedForms)) {
    const outcome = rspecRedCheck(
      text,
      rspecExample("./spec/average_spec.rb", 2, "pending"),
      rspecExample("./spec/average_spec.rb", 6, "pending"),
    );
    assert.equal(outcome.haltReason, "tdd tests break the marker rules", formName);
    assert.deepEqual(
      outcome.detailLines,
      [
        `spec/average_spec.rb (line ${lineNumber}): "devpipe tdd" outside a pending statement, where code cannot remove it — ${rspecAdvice}`,
      ],
      formName,
    );
  }
});

test("AC2a on RSpec: confirmed examples are counted per file by declaration line, and the count must match the markers exactly", () => {
  const loopedSpec =
    'RSpec.describe "average" do\n  [[[2, 4, 6], 4], [[5], 5], [[1, 2], 1.5]].each do |numbers, expected|\n' +
    '    it "averages #{numbers}" do\n      pending("devpipe tdd")\n      expect(Average.of(numbers)).to eq(expected)\n    end\n  end\nend\n';
  const loopedResults = [1, 2, 3].map(() => rspecExample("./spec/average_spec.rb", 3, "pending"));
  const confirmed = rspecRedCheck(loopedSpec, ...loopedResults);
  assert.equal(confirmed.outcome, "confirmed", confirmed.detailLines?.join("\n"));
  assert.match(confirmed.summaryLine, /^tdd: 1 marked test\(s\) confirmed red/);
  assert.equal(
    readFileSync(join(confirmed.repositoryDirectory, "spec", "average_spec.rb"), "utf8"),
    loopedSpec.replace('      pending("devpipe tdd")\n', ""),
  );

  // Three runs of one looped example must not stand in for another file's marked example that
  // RSpec never collected.
  const uncollected = rspecRepositoryWithTddSpec(loopedSpec);
  tddCheckpoint(uncollected.repositoryDirectory, "spec/median_spec.rb", averageSpec.replaceAll("verage", "edian"));
  const uncollectedOutcome = confirmTddTestsRed(
    uncollected.repositoryDirectory,
    uncollected.baseCommitSha,
    ["rspec"],
    fakeRspecRunner(rspecResults(...loopedResults)),
  );
  assert.equal(uncollectedOutcome.outcome, "halt");
  assert.deepEqual(uncollectedOutcome.detailLines, [
    "only 0 of 1 pending RSpec examples reported in spec/median_spec.rb — the rest were not collected or not run",
  ]);

  // One statement in a hook makes both examples pending under tdd's reason; stripping it is all
  // code can account for, so the example without a statement of its own halts the check.
  const hookSpec =
    'RSpec.describe "average" do\n  before { pending("devpipe tdd") }\n\n  it "averages three numbers" do\n    expect(Average.of([2, 4, 6])).to eq(4)\n  end\n\n' +
    "  its(:size) { is_expected.to eq(1) }\nend\n";
  const surplus = rspecRedCheck(
    hookSpec,
    rspecExample("./spec/average_spec.rb", 4, "pending"),
    rspecExample("./spec/average_spec.rb", 8, "pending"),
  );
  assert.equal(surplus.outcome, "halt");
  assert.deepEqual(surplus.detailLines, [
    `2 examples in spec/average_spec.rb are pending as "devpipe tdd" but only 1 carry the statement — ${rspecAdvice}`,
  ]);
});

test("AC2a: on a mixed target each runner's results are judged though tdd counted no marker for it; only absent results are excused", () => {
  const heldOptionsTest =
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nconst medianModulePath = "../src/median.js";\n\n' +
    `const heldOptions = { todo: 1 === 1 };\nawait test("held options", heldOptions, ${medianTestBody});\n`;
  const mixedRepository = () => {
    const { repositoryDirectory, baseCommitSha } = rspecRepositoryWithTddSpec();
    mkdirSync(join(repositoryDirectory, "test"));
    return { repositoryDirectory, baseCommitSha };
  };
  const confirmedRspecResults = rspecResults(
    rspecExample("./spec/calculator_spec.rb", 2, "passed"),
    rspecExample("./spec/average_spec.rb", 4, "pending"),
  );
  // RSpec's marked run is faked; node:test really runs when the target has a test for it.
  const mixedRunner = (repositoryDirectory, runsNodeTest) => (extraEnvironment, runLabel) => {
    if (runLabel.endsWith("(unmarked)")) return { passed: false, failureReport: "1 example, 1 failure" };
    writeFileSync(/--out "((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.SPEC_OPTS)[1], confirmedRspecResults);
    return runsNodeTest ? nodeTestSuiteRunner(repositoryDirectory)(extraEnvironment, runLabel) : { passed: true, failureReport: "" };
  };

  // No node:test marker and no node:test results: the validation commands never ran node:test.
  const rspecOnly = mixedRepository();
  const rspecOnlyOutcome = confirmTddTestsRed(
    rspecOnly.repositoryDirectory,
    rspecOnly.baseCommitSha,
    ["node:test", "rspec"],
    mixedRunner(rspecOnly.repositoryDirectory, false),
  );
  assert.equal(rspecOnlyOutcome.outcome, "confirmed", rspecOnlyOutcome.detailLines?.join("\n"));

  // No marker literal for code to count, yet node:test reports the tdd test todo: it would stay
  // todo, and failing, past validate.
  const heldTodo = mixedRepository();
  tddCheckpoint(heldTodo.repositoryDirectory, "test/median.test.mjs", heldOptionsTest);
  const heldTodoOutcome = confirmTddTestsRed(
    heldTodo.repositoryDirectory,
    heldTodo.baseCommitSha,
    ["node:test", "rspec"],
    mixedRunner(heldTodo.repositoryDirectory, true),
  );
  assert.equal(heldTodoOutcome.outcome, "halt");
  assert.deepEqual(heldTodoOutcome.detailLines, [
    '"held options" (test/median.test.mjs:6) is todo in a form code cannot remove — declare the test as test("name", { todo: true }, …) opening its own line',
  ]);
  assert.equal(readFileSync(join(heldTodo.repositoryDirectory, "spec", "average_spec.rb"), "utf8"), averageSpec);
  assert.notEqual(gitIn(heldTodo.repositoryDirectory, "log", "-1", "--format=%s"), tddUnmarkCommitSubject);

  // The RSpec twin: a node:test target whose tdd round also added a skipped RSpec example.
  const skippedExample = nodeTestRepository();
  tddCheckpoint(skippedExample.repositoryDirectory, "test/average.test.js", averageTests);
  mkdirSync(join(skippedExample.repositoryDirectory, "spec"));
  tddCheckpoint(
    skippedExample.repositoryDirectory,
    "spec/median_spec.rb",
    'RSpec.describe "median" do\n  skip "finds the middle" do\n    expect(Median.of([1, 2, 9])).to eq(2)\n  end\nend\n',
  );
  const nodeRunner = nodeTestSuiteRunner(skippedExample.repositoryDirectory);
  const frameworks = ["node:test", "rspec"];
  const skippedExampleOutcome = confirmTddTestsRed(
    skippedExample.repositoryDirectory,
    skippedExample.baseCommitSha,
    frameworks,
    (extraEnvironment, runLabel) => {
      if (runLabel.endsWith("(marked)")) {
        const skippedResult = rspecExample("./spec/median_spec.rb", 2, "pending", "No reason given");
        writeFileSync(/--out "((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.SPEC_OPTS)[1], rspecResults(skippedResult));
      }
      return nodeRunner(extraEnvironment, runLabel);
    },
  );
  assert.equal(skippedExampleOutcome.outcome, "halt");
  assert.deepEqual(skippedExampleOutcome.detailLines, [
    `"./spec/median_spec.rb:2" (spec/median_spec.rb:2) is pending as "No reason given", not under tdd's marker — a skipped example never runs, and code removes only its own marker; ${rspecAdvice}`,
  ]);
  assert.equal(readFileSync(join(skippedExample.repositoryDirectory, "test", "average.test.js"), "utf8"), averageTests);

  const noRspecRun = nodeTestRepository();
  tddCheckpoint(noRspecRun.repositoryDirectory, "test/average.test.js", averageTests);
  assert.equal(
    confirmTddTestsRed(
      noRspecRun.repositoryDirectory,
      noRspecRun.baseCommitSha,
      frameworks,
      nodeTestSuiteRunner(noRspecRun.repositoryDirectory),
    ).outcome,
    "confirmed",
  );
});

test("a tdd rerun after the unmark commit is judged as its own round; AC2b still measures from before the first", () => {
  const { repositoryDirectory, baseCommitSha } = nodeTestRepository();
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  assert.equal(
    confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], nodeTestSuiteRunner(repositoryDirectory)).outcome,
    "confirmed",
  );
  writeFileSync(
    join(repositoryDirectory, "src", "average.js"),
    "export const average = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;\n",
  );
  gitIn(repositoryDirectory, "add", "src/average.js");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "agent(implement): checkpoint src/average.js");
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), []);

  const roundOneText = readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8");
  const roundTwoTest =
    '\ntest("average of nothing throws", { todo: true }, async () => {\n  const { average } = await import(averageModulePath);\n  assert.throws(() => average([]));\n});\n';
  tddCheckpoint(repositoryDirectory, "test/average.test.js", roundOneText + roundTwoTest);
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), [
    "FAILED: 1 tdd expected-failure marker(s) remain in test/average.test.js",
  ]);
  const roundTwoOutcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], nodeTestSuiteRunner(repositoryDirectory));
  assert.equal(roundTwoOutcome.outcome, "confirmed", roundTwoOutcome.detailLines?.join("\n"));
  assert.match(roundTwoOutcome.summaryLine, /^tdd: 1 marked test\(s\) confirmed red/);
  assert.equal(
    readFileSync(join(repositoryDirectory, "test", "average.test.js"), "utf8"),
    roundOneText + roundTwoTest.replace("{ todo: true }, ", ""),
  );
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), []);
});

test("AC2b: a placeholder tdd created fails validate while it exists; one already in the repo never does", () => {
  const { repositoryDirectory, specDirectory, baseCommitSha } = nodeTestRepository();
  writeFileSync(join(repositoryDirectory, "src", "legacy.devpipe_tdd_stub.js"), "export {};\n");
  gitIn(repositoryDirectory, "add", "-A");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "a stub the project already had");
  tddCheckpoint(repositoryDirectory, "src/legacy.devpipe_tdd_stub.js", "export const touched = true;\n");
  tddCheckpoint(repositoryDirectory, "src/average.devpipe_tdd_stub.js", "export const average = () => 0;\n");
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), [
    "FAILED: tdd placeholder still exists — src/average.devpipe_tdd_stub.js (replace it with real code at the real path and delete it)",
  ]);
  const validation = runValidationNode(repositoryDirectory, baseCommitSha);
  assert.equal(validation.passed, false);
  assert.match(validation.failureReport, /tdd placeholder still exists/);
  gitIn(repositoryDirectory, "rm", "--quiet", "src/average.devpipe_tdd_stub.js");
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), []);
  assert.equal(existsSync(specDirectory), true);
});

test("AC2c: tdd halts at entry without validationCommands or a supported framework", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  assert.equal(tddEntryHaltDecision(repositoryDirectory, specDirectory), undefined);

  const noFramework = temporaryDirectory("devpipe-tdd-entry-");
  writeFileSync(join(noFramework, ".devpipe.json"), JSON.stringify({ validationCommands: ["make check"] }));
  const noFrameworkHalt = tddEntryHaltDecision(noFramework, join(noFramework, "specs", "0001-x"));
  assert.match(noFrameworkHalt.haltReason, /no supported test framework/);
  assert.equal(noFrameworkHalt.resumeNode, "tdd");

  const noCommands = temporaryDirectory("devpipe-tdd-entry-");
  writeFileSync(join(noCommands, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  const noCommandsHalt = tddEntryHaltDecision(noCommands, join(noCommands, "specs", "0001-x"));
  assert.match(noCommandsHalt.haltReason, /needs validationCommands/);
  assert.match(noCommandsHalt.detailLines.join("\n"), /COMPLEXITY: trivial.*complexity\.md/);
});

test("AC7b and AC7c: tdd's exit halts on an open question in plan.md, then on no worktree file written", () => {
  const { repositoryDirectory, specDirectory } = nodeTestRepository();
  writeFileSync(join(specDirectory, "plan.md"), "# Plan\n\nOPEN: should average of [] throw?\n");
  assert.deepEqual(tddExitHaltDecision(repositoryDirectory, specDirectory), {
    haltReason: "open questions in plan.md",
    detailLines: ["plan.md:3  OPEN: should average of [] throw?"],
    resumeNode: "tdd",
  });
  writeFileSync(join(specDirectory, "plan.md"), "# Plan\n\nNothing here is unit-testable: the change is prompt text.\n");
  const misratingHalt = tddExitHaltDecision(repositoryDirectory, specDirectory);
  assert.match(misratingHalt.haltReason, /no unit-testable behavior/);
  assert.match(misratingHalt.detailLines.join("\n"), /router misrated/);
  assert.match(misratingHalt.detailLines.join("\n"), /complexity\.md/);
  tddCheckpoint(repositoryDirectory, "test/average.test.js", averageTests);
  assert.equal(tddExitHaltDecision(repositoryDirectory, specDirectory), undefined);
});

test("AC7a: an open question in implementation-notes.md halts before validate, tdd run or not", () => {
  const specDirectory = temporaryDirectory();
  writeFileSync(
    join(specDirectory, "implementation-notes.md"),
    "DECIDED: x — y\nOPEN: test/average.test.js expects 3 for [2, 4]; is that right?\n",
  );
  const haltWithoutPlan = implementExitHaltDecision(specDirectory);
  assert.equal(haltWithoutPlan.haltReason, "implement left open questions in implementation-notes.md");
  writeFileSync(join(specDirectory, "plan.md"), "# Plan\n");
  const haltDecision = implementExitHaltDecision(specDirectory);
  assert.equal(haltDecision.resumeNode, "implement");
  assert.match(haltDecision.detailLines[0], /^implementation-notes\.md:2 {2}OPEN: test\/average\.test\.js/);
  assert.match(haltDecision.detailLines.at(-1), /--from validate/);
  writeFileSync(join(specDirectory, "implementation-notes.md"), "OPEN: is the skill in place?\nDECIDED: moved by hand\n");
  assert.equal(implementExitHaltDecision(specDirectory), undefined);
});

test("AC1: tdd sits between solution and implement, is skipped on trivial runs, and solution halts resume at it", () => {
  assert.deepEqual(pipelineNodeNames.slice(pipelineNodeNames.indexOf("solution"), pipelineNodeNames.indexOf("implement") + 1), [
    "solution",
    "tdd",
    "implement",
  ]);
  const stageNames = pipelineStages.map((stageDefinition) => stageDefinition.stageName);
  assert.equal(stageNames.indexOf("tdd"), stageNames.indexOf("solution") + 1);
  assert.equal(stageNames.indexOf("implement"), stageNames.indexOf("tdd") + 1);
  assert.equal(stageSkippedAtTier("tdd", "trivial"), true);
  assert.equal(stageSkippedAtTier("solution", "trivial"), true);
  assert.equal(stageSkippedAtTier("tdd", "standard"), false);
  assert.equal(stageSkippedAtTier("tdd", "deep"), false);
  assert.equal(stageSkippedAtTier("implement", "trivial"), false);

  const specDirectory = temporaryDirectory();
  writeFileSync(join(specDirectory, "solution.md"), "# Solution\n\nOPEN: robust or status-quo?\n");
  assert.equal(solutionGateHaltDecision(specDirectory).resumeNode, "tdd");
  writeFileSync(join(specDirectory, "solution.md"), "# Solution\n\nnothing decided\n");
  assert.equal(solutionGateHaltDecision(specDirectory).resumeNode, "solution");
  writeFileSync(join(specDirectory, "solution.md"), "# Solution\n\nDECIDED: solution robust — dominates\n");
  assert.equal(solutionGateHaltDecision(specDirectory), undefined);
});

test("the tdd prompts name every expected-failure marker, the detected frameworks and the plan.md path", () => {
  const tddStage = pipelineStages.find((stageDefinition) => stageDefinition.stageName === "tdd");
  for (const marker of ["{ todo: true }", "test.failing(", "test.fails(", 'pending("devpipe tdd")', "devpipe_tdd_stub"]) {
    assert.ok(tddStage.systemPrompt.includes(marker), marker);
  }
  const prompt = tddStage.buildPrompt("specs/0042-x", "task", undefined, { detectedTestFrameworks: ["node:test", "rspec"] });
  assert.match(prompt, /Test frameworks detected in this repository: node:test, rspec\./);
  assert.match(prompt, /specs\/0042-x\/plan\.md/);
});
