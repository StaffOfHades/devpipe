import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const worktreeModulePath = "../../dist/platform/worktree.js";

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function checkoutWithSetupCommands(setupCommands) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-run-start-test-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  if (setupCommands) writeFileSync(join(checkoutDirectory, ".devpipe.json"), JSON.stringify({ setupCommands }));
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

function freshRunLogPath() {
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-run-log-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  return runLogPath;
}

function runLogLines(runLogPath) {
  if (!existsSync(runLogPath)) return [];
  return readFileSync(runLogPath, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

test("setupCommands with a non-string entry fails setup naming the value, before any command runs", async () => {
  const { runWorktreeSetupCommands } = await import(worktreeModulePath);
  const worktreeDirectory = mkdtempSync(join(tmpdir(), "devpipe-setup-shape-test-"));
  const markerPath = join(worktreeDirectory, "first-command-ran");
  for (const setupCommands of [[`touch "${markerPath}"`, ["npm", "run", "build"]], "npm ci", null]) {
    writeFileSync(join(worktreeDirectory, ".devpipe.json"), JSON.stringify({ setupCommands }));
    assert.throws(
      () => runWorktreeSetupCommands(worktreeDirectory),
      /^Error: worktree setup failed: setupCommands in .*\.devpipe\.json is .*not a list of command strings$/,
    );
    assert.equal(existsSync(markerPath), false);
  }
});

test("a failing setup command rejects with today's error and appends one run-log line: first-line outcome and the pre-stage fields", async () => {
  const { runPipeline } = await import(pipelineModulePath);
  const { worktreesRootForRepository } = await import(worktreeModulePath);
  const checkoutDirectory = checkoutWithSetupCommands(["false"]);
  const runLogPath = freshRunLogPath();
  const calledAt = Date.now();

  await assert.rejects(runPipeline("add thing", checkoutDirectory, { interactiveEnabled: false }), (error) => {
    assert.match(error.message, /^worktree setup failed: false\n/);
    return true;
  });

  const loggedLines = runLogLines(runLogPath);
  assert.equal(loggedLines.length, 1);
  const [runLogLine] = loggedLines;
  assert.equal(runLogLine.schemaVersion, 1);
  assert.equal(runLogLine.outcome, "error: worktree setup failed: false");
  assert.equal(runLogLine.specDirectoryName, "0001-add-thing");
  assert.equal(runLogLine.repositoryPath, checkoutDirectory);
  assert.equal(runLogLine.taskDescription, "add thing");
  assert.equal(runLogLine.complexityTier, null);
  assert.equal(runLogLine.routing, null);
  assert.deepEqual(runLogLine.stages, []);
  assert.equal(runLogLine.totalCostUsd, 0);
  const startedAtMs = Date.parse(runLogLine.startedAt);
  const worktreeCreatedMs = statSync(join(worktreesRootForRepository(checkoutDirectory), "0001-add-thing")).birthtimeMs;
  assert.ok(startedAtMs >= calledAt - 1000, `startedAt ${runLogLine.startedAt} predates the call`);
  assert.ok(startedAtMs <= worktreeCreatedMs, `startedAt ${runLogLine.startedAt} is later than the worktree's creation`);
  assert.ok(Date.parse(runLogLine.finishedAt) >= startedAtMs);
});

test("a failure inside ensureRunWorktree (git worktree add refused) appends one line with the error's first line", async () => {
  const { runPipeline } = await import(pipelineModulePath);
  const { worktreesRootForRepository } = await import(worktreeModulePath);
  const checkoutDirectory = checkoutWithSetupCommands(undefined);
  const occupiedWorktreePath = join(worktreesRootForRepository(checkoutDirectory), "0001-add-thing");
  mkdirSync(occupiedWorktreePath, { recursive: true });
  writeFileSync(join(occupiedWorktreePath, "leftover.txt"), "not a worktree\n");
  const runLogPath = freshRunLogPath();

  await assert.rejects(runPipeline("add thing", checkoutDirectory, { interactiveEnabled: false }), /git worktree add/);

  const loggedLines = runLogLines(runLogPath);
  assert.equal(loggedLines.length, 1);
  assert.match(loggedLines[0].outcome, /^error: Command failed: git worktree add\b/);
  assert.doesNotMatch(loggedLines[0].outcome, /\n/);
  assert.equal(loggedLines[0].specDirectoryName, "0001-add-thing");
  assert.deepEqual(loggedLines[0].stages, []);
});

test("a run with worktrees disabled that fails before stages (resumed spec folder missing) appends one line", async () => {
  const { runPipeline } = await import(pipelineModulePath);
  const checkoutDirectory = checkoutWithSetupCommands(undefined);
  const runLogPath = freshRunLogPath();

  await assert.rejects(
    runPipeline("resume the thing", checkoutDirectory, {
      interactiveEnabled: false,
      worktreeEnabled: false,
      resumeSpecDirectoryName: "0007-missing",
      startNode: "plan",
    }),
    /spec directory not found/,
  );

  const loggedLines = runLogLines(runLogPath);
  assert.equal(loggedLines.length, 1);
  assert.equal(loggedLines[0].outcome, `error: spec directory not found: ${join(checkoutDirectory, "specs", "0007-missing")}`);
  assert.equal(loggedLines[0].specDirectoryName, "0007-missing");
  assert.equal(loggedLines[0].taskDescription, "resume the thing");
  assert.equal(loggedLines[0].complexityTier, null);
  assert.equal(loggedLines[0].totalCostUsd, 0);
});
