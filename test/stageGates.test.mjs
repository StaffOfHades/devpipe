import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runValidationNode, stageOutputHaltReason } from "../dist/pipeline.js";

const temporaryDirectory = () => mkdtempSync(join(tmpdir(), "devpipe-stage-gates-test-"));
const reviewStage = { stageName: "review", outputArtifact: "review.md" };

test("a stage that wrote no output artifact halts before its gate", () => {
  assert.equal(
    stageOutputHaltReason({ stageName: "plan", outputArtifact: "requirements.md" }, undefined, [], temporaryDirectory()),
    "plan ended without writing requirements.md",
  );
});

test("a stage that ended early and left a stale artifact halts; a rewritten or deliberately kept one does not", () => {
  const specDirectory = temporaryDirectory();
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: APPROVE\n");
  assert.equal(
    stageOutputHaltReason(reviewStage, "error_max_turns", [], specDirectory),
    "review ended early (error_max_turns) and left review.md unchanged",
  );
  assert.equal(stageOutputHaltReason(reviewStage, "error_max_turns", ["review.md"], specDirectory), undefined);
  assert.equal(stageOutputHaltReason(reviewStage, undefined, [], specDirectory), undefined);
});

test("implement is exempt: its notes are optional and validate is its gate", () => {
  assert.equal(
    stageOutputHaltReason({ stageName: "implement", outputArtifact: "implementation-notes.md" }, "error_max_turns", [], temporaryDirectory()),
    undefined,
  );
});

function repositoryWithConfig(configText) {
  const workingDirectory = temporaryDirectory();
  writeFileSync(join(workingDirectory, ".devpipe.json"), configText);
  return workingDirectory;
}

test("validation passes a green command that prints more than execSync's default buffer", () => {
  const chattyCommand = `node -e "process.stdout.write('x'.repeat(3 * 1024 * 1024))"`;
  assert.equal(runValidationNode(repositoryWithConfig(JSON.stringify({ validationCommands: [chattyCommand] }))).passed, true);
});

test("validation fails a command that outlives validationTimeoutSeconds and says so", () => {
  const outcome = runValidationNode(
    repositoryWithConfig(JSON.stringify({ validationCommands: [`node -e "setTimeout(() => {}, 30000)"`], validationTimeoutSeconds: 1 })),
  );
  assert.equal(outcome.passed, false);
  assert.match(outcome.failureReport, /timed out after 1s/);
});

test("an unparseable .devpipe.json is an error, never a skipped gate", () => {
  assert.throws(() => runValidationNode(repositoryWithConfig("{ not json")), /not valid JSON/);
});

test("the task is recorded once in task.md, read back on resume, and the file wins", async () => {
  const { execFileSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { resolveTaskDescription } = await import("../dist/pipeline.js");
  const specDirectory = temporaryDirectory();
  execFileSync("git", ["init", "--quiet"], { cwd: specDirectory });
  assert.throws(() => resolveTaskDescription("", specDirectory), /no task recorded/);
  const task = 'Fix `foo` so "$HOME" is quoted';
  assert.equal(resolveTaskDescription(task, specDirectory), task);
  assert.equal(readFileSync(join(specDirectory, "task.md"), "utf8"), `${task}\n`);
  assert.equal(resolveTaskDescription("", specDirectory), task);
  assert.equal(resolveTaskDescription("something else", specDirectory), task);
});

test("validation commands come from the base commit, not from a .devpipe.json rewritten during the run", async () => {
  const { execFileSync } = await import("node:child_process");
  const workingDirectory = temporaryDirectory();
  const gitHere = (...gitArguments) => execFileSync("git", gitArguments, { cwd: workingDirectory, stdio: "pipe" }).toString().trim();
  const commit = (message) => gitHere("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-am", message);
  gitHere("init", "--quiet");
  commit("no config yet");
  const commitWithoutConfig = gitHere("rev-parse", "HEAD");
  writeFileSync(join(workingDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: [`node -e "process.exit(1)"`] }));
  gitHere("add", "-A");
  commit("failing gate");
  const commitWithFailingGate = gitHere("rev-parse", "HEAD");
  writeFileSync(join(workingDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: ["true"] }));
  assert.equal(runValidationNode(workingDirectory, commitWithFailingGate).passed, false);
  assert.equal(runValidationNode(workingDirectory, commitWithoutConfig).passed, true);
  assert.equal(runValidationNode(workingDirectory).passed, true);
});
