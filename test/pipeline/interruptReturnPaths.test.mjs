import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
const realGitPath = execFileSync("sh", ["-c", "command -v git"]).toString().trim();

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout(files) {
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-return-path-")));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  for (const [relativePath, content] of Object.entries(files)) writeFileSync(join(checkoutDirectory, relativePath), content);
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

// The signal lands while a setup command runs and the command survives it (SIGTERM to the
// devpipe pid alone); from there the run is synchronous all the way to the tdd entry halt's
// `return`. Without a turn for the pending signal, the `finally` logs the halt, removes the
// listeners and the signal is lost: devpipe exits as if never interrupted.
test("SIGTERM during a surviving setup command, on a run that then halts with no await left, logs the interrupt and exits non-zero", async () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-return-path-scratch-"));
  const setupStartedPath = join(scratchDirectory, "setup-started");
  const runLogPath = join(scratchDirectory, "runs.jsonl");
  const checkoutDirectory = committedCheckout({
    "app.js": "code\n",
    ".devpipe.json": JSON.stringify({ setupCommands: [`touch "${setupStartedPath}" && sleep 1`] }),
  });
  const specDirectory = join(checkoutDirectory, "specs", "0001-add-thing");
  mkdirSync(specDirectory, { recursive: true });
  writeFileSync(join(specDirectory, "task.md"), "add thing\n");
  writeFileSync(join(specDirectory, "complexity.md"), "COMPLEXITY: standard\n");

  const devpipeEnvironment = {
    ...process.env,
    DEVPIPE_RUN_LOG: runLogPath,
    DEVPIPE_CLAUDE_BINARY: join(scratchDirectory, "no-stage-may-start"),
  };
  delete devpipeEnvironment.NODE_TEST_CONTEXT;
  const devpipeProcess = spawn(process.execPath, [devpipeEntryPath, "--spec", "0001-add-thing", "--from", "tdd", "--no-interactive"], {
    cwd: checkoutDirectory,
    env: devpipeEnvironment,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let combinedOutput = "";
  devpipeProcess.stdout.on("data", (chunk) => (combinedOutput += chunk));
  devpipeProcess.stderr.on("data", (chunk) => (combinedOutput += chunk));
  const exited = new Promise((resolve) => devpipeProcess.on("exit", (code, signal) => resolve({ code, signal })));
  try {
    assert.ok(await waitForFile(setupStartedPath, 30000), `setup never started:\n${combinedOutput}`);
    devpipeProcess.kill("SIGTERM");
    const exitResult = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(undefined), 10000).unref())]);
    assert.ok(exitResult, `devpipe did not exit within 10 s:\n${combinedOutput}`);
    assert.equal(exitResult.code, 143, `exit ${JSON.stringify(exitResult)}:\n${combinedOutput}`);
    assert.match(combinedOutput, /tdd needs validationCommands/, "the run reached the halt before the signal was delivered");
    const loggedLines = readFileSync(runLogPath, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line));
    assert.equal(loggedLines.length, 1, JSON.stringify(loggedLines));
    assert.equal(loggedLines[0].outcome, "error: interrupted by SIGTERM during tdd");
    assert.equal(loggedLines[0].specDirectoryName, "0001-add-thing");
  } finally {
    try {
      process.kill(-devpipeProcess.pid, "SIGKILL");
    } catch {}
    devpipeProcess.stdout.destroy();
    devpipeProcess.stderr.destroy();
  }
});

// Fake `git` and `gh` first on PATH: `git push` and `gh pr view` die the way a terminal Ctrl+C
// kills them, and every gh call is recorded so an outward write after the interrupt shows.
function publishFixture({ pushDies }) {
  const fakeBinDirectory = mkdtempSync(join(tmpdir(), "devpipe-fake-bin-"));
  const ghCallLogPath = join(fakeBinDirectory, "gh-calls.log");
  writeFileSync(
    join(fakeBinDirectory, "git"),
    `#!/bin/sh\nif [ "$1" = push ]; then ${pushDies ? "kill -INT $$" : "exit 0"}; fi\nexec "${realGitPath}" "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(fakeBinDirectory, "gh"),
    `#!/bin/sh\necho "$*" >> "${ghCallLogPath}"\nif [ "$2" = view ]; then kill -INT $$; fi\necho https://github.com/owner/repo/pull/1\n`,
    { mode: 0o755 },
  );
  const repositoryDirectory = committedCheckout({ "app.js": "code\n" });
  git(repositoryDirectory, "remote", "add", "origin", "https://github.com/owner/repo.git");
  writeFileSync(join(repositoryDirectory, "merge-request.md"), "# Add thing\n\nBody.\n");
  return { fakeBinDirectory, ghCallLogPath, repositoryDirectory };
}

async function withPathFirst(directory, callback) {
  const originalPath = process.env.PATH;
  process.env.PATH = `${directory}:${originalPath}`;
  try {
    return await callback();
  } finally {
    process.env.PATH = originalPath;
  }
}

test("a `gh pr view` killed by Ctrl+C stops publishing: no `gh pr create` follows and the interrupt propagates", async () => {
  const { publishMergeRequest } = await import("../../dist/pipeline/publish.js");
  const { fakeBinDirectory, ghCallLogPath, repositoryDirectory } = publishFixture({ pushDies: false });

  await withPathFirst(fakeBinDirectory, () => {
    assert.throws(
      () => publishMergeRequest(repositoryDirectory, "devpipe/0001-add-thing", join(repositoryDirectory, "merge-request.md")),
      (error) => error.name === "RunInterruptedError" && error.signal === "SIGINT",
    );
  });
  const ghCalls = readFileSync(ghCallLogPath, "utf8");
  assert.match(ghCalls, /^pr view /m);
  assert.doesNotMatch(ghCalls, /pr create|pr edit/);
});

test("a `git push` killed by Ctrl+C propagates as an interrupt, not PUSH-SKIPPED, and opens no MR", async () => {
  const { publishMergeRequest } = await import("../../dist/pipeline/publish.js");
  const { fakeBinDirectory, ghCallLogPath, repositoryDirectory } = publishFixture({ pushDies: true });

  await withPathFirst(fakeBinDirectory, () => {
    assert.throws(
      () => publishMergeRequest(repositoryDirectory, "devpipe/0001-add-thing", join(repositoryDirectory, "merge-request.md")),
      (error) => error.name === "RunInterruptedError" && error.signal === "SIGINT",
    );
  });
  assert.equal(existsSync(ghCallLogPath), false);
});

test("a ticket note whose MR lookup is killed by Ctrl+C posts no comment and propagates the interrupt", async () => {
  const { publishOrDeferTicketNote } = await import("../../dist/pipeline/publishStep.js");
  const { fakeBinDirectory, ghCallLogPath, repositoryDirectory } = publishFixture({ pushDies: false });
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-ticket-note-spec-"));

  await withPathFirst(fakeBinDirectory, () => {
    assert.throws(
      () => publishOrDeferTicketNote("#7", true, repositoryDirectory, specDirectory, "0001-add-thing"),
      (error) => error.name === "RunInterruptedError" && error.signal === "SIGINT",
    );
  });
  assert.doesNotMatch(readFileSync(ghCallLogPath, "utf8"), /issue comment/);
});
