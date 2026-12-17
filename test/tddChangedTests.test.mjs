import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmTddTestsRed, existingTestFilesChangedByTdd, tddValidationFailures } from "../dist/tdd.js";
import { pipelineStages } from "../dist/stages.js";

function gitIn(directory, ...gitArguments) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: directory, stdio: "pipe" }).toString().trim();
}

function repositoryWithBaseline(files) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-tdd-changed-"));
  for (const [relativePath, content] of Object.entries(files)) {
    mkdirSync(join(repositoryDirectory, relativePath, ".."), { recursive: true });
    writeFileSync(join(repositoryDirectory, relativePath), content);
  }
  gitIn(repositoryDirectory, "init", "--quiet");
  gitIn(repositoryDirectory, "add", "-A");
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", "baseline");
  return { repositoryDirectory, baseCommitSha: gitIn(repositoryDirectory, "rev-parse", "HEAD") };
}

function tddCheckpoint(repositoryDirectory, relativePath, content) {
  writeFileSync(join(repositoryDirectory, relativePath), content);
  gitIn(repositoryDirectory, "add", "--", relativePath);
  gitIn(repositoryDirectory, "commit", "--quiet", "-m", `agent(tdd): checkpoint ${relativePath}`);
}

function nodeTestSuiteRunner(repositoryDirectory) {
  return (extraEnvironment) => {
    const environment = { ...process.env, ...extraEnvironment };
    delete environment.NODE_TEST_CONTEXT;
    try {
      execFileSync("node", ["--test"], { cwd: repositoryDirectory, stdio: "pipe", env: environment });
      return { passed: true, failureReport: "" };
    } catch {
      return { passed: false, failureReport: "failed" };
    }
  };
}

const calculatorTestHeader = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { divide } from "../src/calculator.js";\n\n';
const quotientTest = 'test("divide returns the quotient", () => {\n  assert.equal(divide(12, 3), 4);\n});\n';
const throwingTest = '\ntest("divide by zero throws", () => {\n  assert.throws(() => divide(7, 0));\n});\n';
const markedInfinityTest = '\ntest("divide by zero returns Infinity", { todo: true }, () => {\n  assert.equal(divide(7, 0), Infinity);\n});\n';

function calculatorRepository() {
  return repositoryWithBaseline({
    "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }),
    "src/calculator.js": 'export function divide(left, right) {\n  if (right === 0) throw new Error("zero");\n  return left / right;\n}\n',
    "test/calculator.test.js": calculatorTestHeader + quotientTest + throwingTest,
  });
}

test("an existing test tdd rewrites under the marker is confirmed red, unmarked in place, and named to the reviewer", () => {
  const { repositoryDirectory, baseCommitSha } = calculatorRepository();
  tddCheckpoint(repositoryDirectory, "test/calculator.test.js", calculatorTestHeader + quotientTest + markedInfinityTest);
  assert.deepEqual(existingTestFilesChangedByTdd(repositoryDirectory, baseCommitSha), []);

  const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], nodeTestSuiteRunner(repositoryDirectory));
  assert.equal(outcome.outcome, "confirmed", JSON.stringify(outcome));
  assert.match(outcome.summaryLine, /1 marked test\(s\) confirmed red/);
  assert.equal(
    readFileSync(join(repositoryDirectory, "test", "calculator.test.js"), "utf8"),
    calculatorTestHeader + quotientTest + markedInfinityTest.replace("{ todo: true }, ", ""),
  );
  assert.deepEqual(tddValidationFailures(repositoryDirectory, baseCommitSha), []);
  assert.deepEqual(existingTestFilesChangedByTdd(repositoryDirectory, baseCommitSha), ["test/calculator.test.js"]);
});

test("a changed existing test that already passes halts the red check like a new one", () => {
  const { repositoryDirectory, baseCommitSha } = calculatorRepository();
  const markedButGreen = '\ntest("divide by zero throws", { todo: true }, () => {\n  assert.throws(() => divide(7, 0), Error);\n});\n';
  tddCheckpoint(repositoryDirectory, "test/calculator.test.js", calculatorTestHeader + quotientTest + markedButGreen);
  const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], nodeTestSuiteRunner(repositoryDirectory));
  assert.equal(outcome.outcome, "halt");
  assert.match(outcome.detailLines.join("\n"), /"divide by zero throws" \(test\/calculator\.test\.js:\d+\) passes before implement/);
});

test("an existing test changed without a marker fails the marked run as a test that is not tdd's", () => {
  const { repositoryDirectory, baseCommitSha } = calculatorRepository();
  const unmarkedRewrite = markedInfinityTest.replace("{ todo: true }, ", "");
  tddCheckpoint(repositoryDirectory, "test/calculator.test.js", calculatorTestHeader + quotientTest + unmarkedRewrite);
  const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], nodeTestSuiteRunner(repositoryDirectory));
  assert.equal(outcome.outcome, "halt");
  assert.match(outcome.detailLines.join("\n"), /1 tests added but only 0 carry an expected-failure marker/);
});

test("tests only added beside existing ones name no existing file as changed", () => {
  const { repositoryDirectory, baseCommitSha } = calculatorRepository();
  const appendedTest = '\ntest("divide of negatives", { todo: true }, async () => {\n  const { divideAll } = await import("../src/" + "calculator.js");\n  assert.equal(divideAll(-6, 3), -2);\n});\n';
  tddCheckpoint(repositoryDirectory, "test/calculator.test.js", calculatorTestHeader + quotientTest + throwingTest + appendedTest);
  assert.equal(confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["node:test"], nodeTestSuiteRunner(repositoryDirectory)).outcome, "confirmed");
  assert.deepEqual(existingTestFilesChangedByTdd(repositoryDirectory, baseCommitSha), []);
});

const rspecBaseline = 'RSpec.describe "calculator" do\n  it "adds" do\n    expect(Calculator.add(1, 1)).to eq(2)\n  end\nend\n';
const rspecChangedExample = 'RSpec.describe "calculator" do\n  it "adds" do\n    pending("devpipe tdd")\n    expect(Calculator.add(1, 1, 1)).to eq(3)\n  end\nend\n';

// Stands in for `bundle exec rspec`: writes the JSON results where SPEC_OPTS points.
function fakeRspecRunner(examples) {
  return (extraEnvironment, runLabel) => {
    if (runLabel.endsWith("(unmarked)")) return { passed: false, failureReport: "1 example, 1 failure" };
    writeFileSync(/--out "((?:[^"\\]|\\.)*)"/.exec(extraEnvironment.SPEC_OPTS)[1], JSON.stringify({ examples }));
    return { passed: true, failureReport: "" };
  };
}

test("RSpec: an existing example changed under the marker is tdd's, though its declaration line is untouched", () => {
  const { repositoryDirectory, baseCommitSha } = repositoryWithBaseline({ "Gemfile.lock": "GEM\n  specs:\n    rspec-rails (7.0.1)\n", "spec/calculator_spec.rb": rspecBaseline });
  tddCheckpoint(repositoryDirectory, "spec/calculator_spec.rb", rspecChangedExample);
  const pendingExample = { file_path: "./spec/calculator_spec.rb", line_number: 2, status: "pending", pending_message: "devpipe tdd", full_description: "calculator adds" };
  const outcome = confirmTddTestsRed(repositoryDirectory, baseCommitSha, ["rspec"], fakeRspecRunner([pendingExample]));
  assert.equal(outcome.outcome, "confirmed", JSON.stringify(outcome));
  assert.equal(readFileSync(join(repositoryDirectory, "spec", "calculator_spec.rb"), "utf8"), rspecChangedExample.replace('    pending("devpipe tdd")\n', ""));
  assert.deepEqual(existingTestFilesChangedByTdd(repositoryDirectory, baseCommitSha), ["spec/calculator_spec.rb"]);

  const passingEarly = repositoryWithBaseline({ "Gemfile.lock": "GEM\n  specs:\n    rspec-rails (7.0.1)\n", "spec/calculator_spec.rb": rspecBaseline });
  tddCheckpoint(passingEarly.repositoryDirectory, "spec/calculator_spec.rb", rspecChangedExample);
  const haltOutcome = confirmTddTestsRed(passingEarly.repositoryDirectory, passingEarly.baseCommitSha, ["rspec"], fakeRspecRunner([{ ...pendingExample, status: "failed", pending_message: null }]));
  assert.equal(haltOutcome.outcome, "halt");
  assert.match(haltOutcome.detailLines.join("\n"), /calculator_spec\.rb:2\) passes before implement/);
});

test("the tdd prompt lets the stage change an existing test, and review hears which files it changed", () => {
  const tddStage = pipelineStages.find((stage) => stage.stageName === "tdd");
  assert.match(tddStage.systemPrompt, /Change an existing test only when\s+the requirements change the behavior it asserts/);
  assert.match(tddStage.systemPrompt, /Mark every test you add or change/);
  assert.doesNotMatch(tddStage.systemPrompt, /never change or delete an existing/);

  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-tdd-changed-spec-"));
  writeFileSync(join(specDirectory, "plan.md"), "# Plan\n");
  const reviewStage = pipelineStages.find((stage) => stage.stageName === "review");
  const promptNaming = reviewStage.buildPrompt(specDirectory, "task", "abc", { existingTestFilesChangedByTdd: ["test/calculator.test.js"] });
  assert.match(promptNaming, /tdd stage changed or deleted existing tests in: test\/calculator\.test\.js/);
  assert.doesNotMatch(reviewStage.buildPrompt(specDirectory, "task", "abc", { existingTestFilesChangedByTdd: [] }), /changed or deleted existing tests/);
});
