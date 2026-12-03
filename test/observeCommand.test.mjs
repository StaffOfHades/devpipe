import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const observationsModulePath = "../dist/observations.js";
const worktreeModulePath = "../dist/worktree.js";
const specRepositoryModulePath = "../dist/specRepository.js";
const hooksModulePath = "../dist/hooks.js";
const devpipeEntryPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));

// Until `observe` exists the CLI reads these arguments as a pipeline task; the fake CLI makes
// any stage that would start fail at once, so no test can reach the real CLI or spend.
const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-observe-scratch-"));
const failingClaudePath = join(scratchDirectory, "fake-claude");
writeFileSync(failingClaudePath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function freshCheckout() {
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-observe-checkout-")));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const observationsLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-observe-log-")), "observations.jsonl");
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

function observationsLogLines(observationsLogPath) {
  if (!existsSync(observationsLogPath)) return [];
  return readFileSync(observationsLogPath, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
}

async function liveRunSpecFolder(checkoutDirectory, specDirectoryName) {
  const { worktreesRootForRepository } = await import(worktreeModulePath);
  const { ensureSpecRepository } = await import(specRepositoryModulePath);
  const worktreePath = join(worktreesRootForRepository(checkoutDirectory), specDirectoryName);
  mkdirSync(worktreePath, { recursive: true });
  git(worktreePath, "init", "-q", "-b", `devpipe/${specDirectoryName}`);
  const specDirectory = join(worktreePath, "specs", specDirectoryName);
  ensureSpecRepository(worktreePath, specDirectory);
  return { worktreePath, specDirectory };
}

test("observe appends one human entry to the global log, with the checkout as repository and no spec", { todo: true }, () => {
  const fixture = freshCheckout();

  const observeResult = runObserve(fixture, "the tdd red check reran the whole suite");

  assert.equal(observeResult.exitCode, 0, observeResult.combinedOutput);
  const loggedLines = observationsLogLines(fixture.observationsLogPath);
  assert.equal(loggedLines.length, 1, JSON.stringify(loggedLines));
  assert.equal(loggedLines[0].kind, "observation");
  assert.match(loggedLines[0].id, /^[0-9a-f]{10}$/);
  assert.equal(loggedLines[0].stage, "human");
  assert.equal(loggedLines[0].model, null);
  assert.equal(loggedLines[0].spec, null);
  assert.equal(loggedLines[0].repository, fixture.checkoutDirectory);
  assert.equal(loggedLines[0].text, "the tdd red check reran the whole suite");
  assert.ok(!Number.isNaN(Date.parse(loggedLines[0].date)), loggedLines[0].date);
});

test("observing the same text twice records two entries with distinct ids", { todo: true }, () => {
  const fixture = freshCheckout();

  assert.equal(runObserve(fixture, "same friction").exitCode, 0);
  assert.equal(runObserve(fixture, "same friction").exitCode, 0);

  const loggedLines = observationsLogLines(fixture.observationsLogPath);
  assert.equal(loggedLines.length, 2, JSON.stringify(loggedLines));
  assert.notEqual(loggedLines[0].id, loggedLines[1].id);
});

test("observe takes text that starts with a dash after a -- separator", { todo: true }, () => {
  const fixture = freshCheckout();

  const observeResult = runObserve(fixture, "--", "--stages skipped validate silently");

  assert.equal(observeResult.exitCode, 0, observeResult.combinedOutput);
  assert.deepEqual(observationsLogLines(fixture.observationsLogPath).map((loggedLine) => loggedLine.text), [
    "--stages skipped validate silently",
  ]);
});

test("observe with neither text nor a mode prints its usage and exits non-zero", { todo: true }, () => {
  const fixture = freshCheckout();

  const observeResult = runObserve(fixture);

  assert.notEqual(observeResult.exitCode, 0);
  assert.match(observeResult.combinedOutput, /usage: devpipe observe/);
  assert.equal(existsSync(fixture.observationsLogPath), false);
});

test("devpipe --help lists the observe subcommand", { todo: true }, () => {
  const helpOutput = execFileSync(process.execPath, [devpipeEntryPath, "--help"]).toString();
  assert.match(helpOutput, /devpipe observe/);
});

test("observe --spec on a live run appends to its observations.md, commits it as devpipe: observe, and no harvest or human-edit check sees it again", { todo: true }, async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const { collectHumanSpecEdits } = await import(specRepositoryModulePath);
  const { createGitCheckpointHook } = await import(hooksModulePath);
  const fixture = freshCheckout();
  const { worktreePath, specDirectory } = await liveRunSpecFolder(fixture.checkoutDirectory, "0001-add-thing");
  const observationsFilePath = join(specDirectory, "observations.md");
  writeFileSync(observationsFilePath, "plan: the router read no issue body\n");
  await createGitCheckpointHook("plan", worktreePath, specDirectory, false)({ tool_input: { file_path: observationsFilePath } });

  const observeResult = runObserve(fixture, "human: plan asked the same question twice", "--spec", "0001-add-thing");

  assert.equal(observeResult.exitCode, 0, observeResult.combinedOutput);
  assert.equal(
    readFileSync(observationsFilePath, "utf8"),
    "plan: the router read no issue body\nhuman: plan asked the same question twice\n",
  );
  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "devpipe: observe");
  assert.equal(git(specDirectory, "status", "--porcelain"), "");
  const loggedLines = observationsLogLines(fixture.observationsLogPath);
  assert.deepEqual(loggedLines.map((loggedLine) => [loggedLine.text, loggedLine.stage, loggedLine.spec]), [
    ["human: plan asked the same question twice", "human", "0001-add-thing"],
  ]);

  assert.equal(collectHumanSpecEdits(specDirectory), undefined, "the observe write is never announced as a human edit");
  const previousLogPath = process.env.DEVPIPE_OBSERVATIONS_LOG;
  process.env.DEVPIPE_OBSERVATIONS_LOG = fixture.observationsLogPath;
  try {
    harvestObservations({
      workingFolder: specDirectory,
      specName: "0001-add-thing",
      stageName: "research",
      modelIdentifier: "claude-sonnet-5-5",
      repositoryPath: fixture.checkoutDirectory,
      attributeWritersByCheckpointCommits: true,
    });
  } finally {
    if (previousLogPath === undefined) delete process.env.DEVPIPE_OBSERVATIONS_LOG;
    else process.env.DEVPIPE_OBSERVATIONS_LOG = previousLogPath;
  }
  assert.deepEqual(observationsLogLines(fixture.observationsLogPath).map((loggedLine) => [loggedLine.text, loggedLine.stage]), [
    ["human: plan asked the same question twice", "human"],
    ["plan: the router read no issue body", "plan"],
  ]);
});

test("observe --spec naming an archived run logs that spec globally and leaves the archive untouched", { todo: true }, async () => {
  const { archiveRootForRepository } = await import(worktreeModulePath);
  const fixture = freshCheckout();
  const archivePath = join(archiveRootForRepository(fixture.checkoutDirectory), "0002-old-run");
  mkdirSync(archivePath, { recursive: true });
  writeFileSync(join(archivePath, "requirements.md"), "# old\n");

  const observeResult = runObserve(fixture, "cleanup kept a merged run", "--spec", "0002-old-run");

  assert.equal(observeResult.exitCode, 0, observeResult.combinedOutput);
  assert.deepEqual(readdirSync(archivePath), ["requirements.md"]);
  assert.equal(readFileSync(join(archivePath, "requirements.md"), "utf8"), "# old\n");
  assert.deepEqual(observationsLogLines(fixture.observationsLogPath).map((loggedLine) => [loggedLine.text, loggedLine.spec]), [
    ["cleanup kept a merged run", "0002-old-run"],
  ]);
});

test("observe --spec naming no run exits non-zero, names the spec, and writes nothing", { todo: true }, async () => {
  const { worktreesRootForRepository } = await import(worktreeModulePath);
  const fixture = freshCheckout();

  const observeResult = runObserve(fixture, "lost note", "--spec", "0099-no-such-run");

  assert.notEqual(observeResult.exitCode, 0);
  assert.match(observeResult.combinedOutput, /^observe: .*0099-no-such-run/m);
  assert.equal(existsSync(fixture.observationsLogPath), false);
  assert.equal(existsSync(join(worktreesRootForRepository(fixture.checkoutDirectory), "0099-no-such-run")), false);
  assert.equal(existsSync(join(fixture.checkoutDirectory, "specs")), false);
});

test("observe --list prints unfiled entries newest first", { todo: true }, () => {
  const fixture = freshCheckout();
  for (const observationText of ["alpha friction", "bravo friction", "charlie friction"]) {
    assert.equal(runObserve(fixture, observationText).exitCode, 0);
  }
  const [alphaEntry, bravoEntry, charlieEntry] = observationsLogLines(fixture.observationsLogPath);
  assert.equal(runObserve(fixture, "--filed", bravoEntry.id, "#71").exitCode, 0);

  const listResult = runObserve(fixture, "--list");

  assert.equal(listResult.exitCode, 0, listResult.combinedOutput);
  assert.ok(listResult.combinedOutput.includes(alphaEntry.id), listResult.combinedOutput);
  assert.ok(listResult.combinedOutput.includes(charlieEntry.id), listResult.combinedOutput);
  assert.ok(
    listResult.combinedOutput.indexOf("charlie friction") < listResult.combinedOutput.indexOf("alpha friction"),
    listResult.combinedOutput,
  );
  assert.ok(listResult.combinedOutput.includes("alpha friction"));
  assert.doesNotMatch(listResult.combinedOutput, /bravo friction/);
  assert.ok(!listResult.combinedOutput.includes(bravoEntry.id));
});

test("observe --filed appends one filed line and leaves every existing line byte for byte", { todo: true }, () => {
  const fixture = freshCheckout();
  assert.equal(runObserve(fixture, "to be filed").exitCode, 0);
  const logBeforeFiling = readFileSync(fixture.observationsLogPath, "utf8");
  const [observationEntry] = observationsLogLines(fixture.observationsLogPath);

  const filedResult = runObserve(fixture, "--filed", observationEntry.id, "StaffOfHades/devpipe#70");

  assert.equal(filedResult.exitCode, 0, filedResult.combinedOutput);
  const logAfterFiling = readFileSync(fixture.observationsLogPath, "utf8");
  assert.ok(logAfterFiling.startsWith(logBeforeFiling));
  const appendedLines = logAfterFiling.slice(logBeforeFiling.length).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
  assert.equal(appendedLines.length, 1);
  assert.equal(appendedLines[0].kind, "filed");
  assert.equal(appendedLines[0].id, observationEntry.id);
  assert.equal(appendedLines[0].issueRef, "StaffOfHades/devpipe#70");
  assert.ok(!Number.isNaN(Date.parse(appendedLines[0].date)), appendedLines[0].date);
});

test("observe --filed on an unknown id exits non-zero and writes nothing", { todo: true }, () => {
  const fixture = freshCheckout();
  assert.equal(runObserve(fixture, "an entry").exitCode, 0);
  const logBeforeFiling = readFileSync(fixture.observationsLogPath, "utf8");

  const filedResult = runObserve(fixture, "--filed", "0000000000", "#70");

  assert.notEqual(filedResult.exitCode, 0);
  assert.equal(readFileSync(fixture.observationsLogPath, "utf8"), logBeforeFiling);
});

test("observe --filed on a filed id appends a new mark that wins and prints the issue-ref it replaced", { todo: true }, async () => {
  const { readObservations } = await import(observationsModulePath);
  const fixture = freshCheckout();
  assert.equal(runObserve(fixture, "filed twice").exitCode, 0);
  const [observationEntry] = observationsLogLines(fixture.observationsLogPath);
  assert.equal(runObserve(fixture, "--filed", observationEntry.id, "#70").exitCode, 0);

  const refiledResult = runObserve(fixture, "--filed", observationEntry.id, "#75");

  assert.equal(refiledResult.exitCode, 0, refiledResult.combinedOutput);
  assert.match(refiledResult.combinedOutput, /#70/);
  assert.equal(observationsLogLines(fixture.observationsLogPath).filter((loggedLine) => loggedLine.kind === "filed").length, 2);
  const previousLogPath = process.env.DEVPIPE_OBSERVATIONS_LOG;
  process.env.DEVPIPE_OBSERVATIONS_LOG = fixture.observationsLogPath;
  try {
    assert.equal(readObservations().find((observation) => observation.id === observationEntry.id).filedIssueRef, "#75");
  } finally {
    if (previousLogPath === undefined) delete process.env.DEVPIPE_OBSERVATIONS_LOG;
    else process.env.DEVPIPE_OBSERVATIONS_LOG = previousLogPath;
  }
});
