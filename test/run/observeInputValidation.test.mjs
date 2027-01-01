import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const observationsModulePath = "../../dist/run/observations.js";
const worktreeModulePath = "../../dist/platform/worktree.js";
const specRepositoryModulePath = "../../dist/specification/specRepository.js";
const hooksModulePath = "../../dist/stage/hooks.js";
const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-observe-validation-scratch-"));
const failingClaudePath = join(scratchDirectory, "fake-claude");
writeFileSync(failingClaudePath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function freshCheckout() {
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-observe-validation-checkout-")));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const observationsLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-observe-validation-log-")), "observations.jsonl");
  return { checkoutDirectory, observationsLogPath };
}

function runObserve({ checkoutDirectory, observationsLogPath }, ...observeArguments) {
  const devpipeEnvironment = {
    ...process.env,
    DEVPIPE_OBSERVATIONS_LOG: observationsLogPath,
    DEVPIPE_RUN_LOG: join(scratchDirectory, "runs.jsonl"),
    DEVPIPE_CLAUDE_BINARY: failingClaudePath,
  };
  delete devpipeEnvironment.NODE_TEST_CONTEXT;
  const observeRun = spawnSync(process.execPath, [devpipeEntryPath, "observe", ...observeArguments], {
    cwd: checkoutDirectory,
    env: devpipeEnvironment,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60000,
  });
  return { exitCode: observeRun.status, combinedOutput: `${observeRun.stdout}${observeRun.stderr}` };
}

for (const escapingSpecName of ["..", ".", "../x", "0001-a/../..", "sub/0001-a"]) {
  test(`observe --spec ${escapingSpecName} is refused before anything is written or committed`, async () => {
    const { archiveRootForRepository } = await import(worktreeModulePath);
    const fixture = freshCheckout();
    // An existing archive root and a sibling make `.` and `../x` resolve to real directories.
    const archiveRoot = archiveRootForRepository(fixture.checkoutDirectory);
    mkdirSync(join(archiveRoot, "..", "x"), { recursive: true });
    const checkoutHeadBefore = git(fixture.checkoutDirectory, "rev-parse", "HEAD");

    const observeResult = runObserve(fixture, "escaping note", "--spec", escapingSpecName);

    assert.notEqual(observeResult.exitCode, 0, observeResult.combinedOutput);
    assert.match(observeResult.combinedOutput, /^observe: .*not a run name/m);
    assert.equal(existsSync(fixture.observationsLogPath), false);
    assert.equal(existsSync(join(fixture.checkoutDirectory, "observations.md")), false);
    assert.equal(git(fixture.checkoutDirectory, "rev-parse", "HEAD"), checkoutHeadBefore);
    assert.equal(git(fixture.checkoutDirectory, "status", "--porcelain"), "");
  });
}

test("observe refuses text with a line break and writes nothing", () => {
  const fixture = freshCheckout();

  const observeResult = runObserve(fixture, "first line\nsecond line");

  assert.notEqual(observeResult.exitCode, 0);
  assert.match(observeResult.combinedOutput, /^observe: .*line break/m);
  assert.equal(existsSync(fixture.observationsLogPath), false);
});

for (const modeArguments of [["--list"], ["--filed", "0123456789", "#70"]]) {
  test(`observe --spec with ${modeArguments[0]} prints the usage and exits non-zero`, () => {
    const fixture = freshCheckout();

    const observeResult = runObserve(fixture, ...modeArguments, "--spec", "0001-add-thing");

    assert.notEqual(observeResult.exitCode, 0);
    assert.match(observeResult.combinedOutput, /usage: devpipe observe/);
    assert.equal(existsSync(fixture.observationsLogPath), false);
  });
}

test("a line its stage committed before this attempt started keeps the stage as writer but logs no model", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const { ensureSpecRepository } = await import(specRepositoryModulePath);
  const { createGitCheckpointHook } = await import(hooksModulePath);
  const { checkoutDirectory, observationsLogPath } = freshCheckout();
  const specDirectory = join(checkoutDirectory, "specs", "0001-add-thing");
  ensureSpecRepository(checkoutDirectory, specDirectory);
  const observationsFilePath = join(specDirectory, "observations.md");
  appendFileSync(observationsFilePath, "implement: the interrupted attempt hit a deny rule\n");
  await createGitCheckpointHook("implement", checkoutDirectory, specDirectory, false)({ tool_input: { file_path: observationsFilePath } });

  const previousLogPath = process.env.DEVPIPE_OBSERVATIONS_LOG;
  process.env.DEVPIPE_OBSERVATIONS_LOG = observationsLogPath;
  try {
    harvestObservations({
      workingFolder: specDirectory,
      specName: "0001-add-thing",
      stageName: "implement",
      modelIdentifier: "claude-fable-5-2",
      repositoryPath: checkoutDirectory,
      attributeWritersByCheckpointCommits: true,
      stageStartedAt: new Date(Date.now() + 5000),
    });
    appendFileSync(observationsFilePath, "implement: this attempt's own line\n");
    await createGitCheckpointHook(
      "implement",
      checkoutDirectory,
      specDirectory,
      false,
    )({ tool_input: { file_path: observationsFilePath } });
    harvestObservations({
      workingFolder: specDirectory,
      specName: "0001-add-thing",
      stageName: "implement",
      modelIdentifier: "claude-fable-5-2",
      repositoryPath: checkoutDirectory,
      attributeWritersByCheckpointCommits: true,
      stageStartedAt: new Date(Date.now() - 5000),
    });
  } finally {
    if (previousLogPath === undefined) delete process.env.DEVPIPE_OBSERVATIONS_LOG;
    else process.env.DEVPIPE_OBSERVATIONS_LOG = previousLogPath;
  }

  const loggedLines = readFileSync(observationsLogPath, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    loggedLines.map((loggedLine) => [loggedLine.text, loggedLine.stage, loggedLine.model]),
    [
      ["implement: the interrupted attempt hit a deny rule", "implement", null],
      ["implement: this attempt's own line", "implement", "claude-fable-5-2"],
    ],
  );
});
