import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const worktreeModulePath = "../../dist/platform/worktree.js";
const validationModulePath = "../../dist/pipeline/validation.js";
const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function assertInterruptedBy(signalName) {
  return (error) => {
    assert.equal(error.name, "RunInterruptedError");
    assert.match(`${error.signal} ${error.message}`, new RegExp(signalName));
    return true;
  };
}

test("a setup command killed by a signal throws RunInterruptedError, not `worktree setup failed`", async () => {
  const { runWorktreeSetupCommands } = await import(worktreeModulePath);
  const worktreeDirectory = mkdtempSync(join(tmpdir(), "devpipe-interrupted-setup-"));
  writeFileSync(join(worktreeDirectory, ".devpipe.json"), JSON.stringify({ setupCommands: ["kill -INT $$"] }));

  assert.throws(
    () => runWorktreeSetupCommands(worktreeDirectory),
    (error) => {
      assertInterruptedBy("SIGINT")(error);
      assert.doesNotMatch(error.message, /worktree setup failed/);
      return true;
    },
  );
});

test("validation and red-check commands killed by a signal throw RunInterruptedError instead of recording a result", async () => {
  const { runValidationCommands } = await import(validationModulePath);
  const workingDirectory = mkdtempSync(join(tmpdir(), "devpipe-interrupted-validate-"));

  assert.throws(
    () => runValidationCommands(workingDirectory, { validationCommands: ["kill -TERM $$"], timeoutSeconds: 30 }),
    assertInterruptedBy("SIGTERM"),
  );
  assert.throws(
    () =>
      runValidationCommands(
        workingDirectory,
        { validationCommands: ["kill -INT $$"], timeoutSeconds: 30 },
        {},
        "tdd red check (unmarked)",
        "fail",
      ),
    assertInterruptedBy("SIGINT"),
  );
});

// A temp checkout and a fake Claude CLI (DEVPIPE_CLAUDE_BINARY): the fake never answers, so a
// stage hangs inside query() until the signal, and no test can reach the real CLI or spend.
function interruptibleCheckout({ setupCommand, resumable }) {
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-interrupt-test-")));
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-interrupt-scratch-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  if (setupCommand) writeFileSync(join(checkoutDirectory, ".devpipe.json"), JSON.stringify({ setupCommands: [setupCommand] }));
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  if (resumable) {
    const specDirectory = join(checkoutDirectory, "specs", "0001-add-thing");
    mkdirSync(specDirectory, { recursive: true });
    writeFileSync(join(specDirectory, "task.md"), "add thing\n");
    writeFileSync(join(specDirectory, "complexity.md"), "COMPLEXITY: standard\n");
  }
  const fakeClaudePath = join(scratchDirectory, "fake-claude");
  const stageStartedPath = join(scratchDirectory, "stage-started");
  const fakeClaudePidPath = join(scratchDirectory, "fake-claude.pid");
  writeFileSync(fakeClaudePath, `#!/bin/sh\necho $$ > "${fakeClaudePidPath}"\ntouch "${stageStartedPath}"\nexec sleep 30\n`, {
    mode: 0o755,
  });
  return {
    checkoutDirectory,
    scratchDirectory,
    fakeClaudePath,
    stageStartedPath,
    fakeClaudePidPath,
    runLogPath: join(scratchDirectory, "runs.jsonl"),
  };
}

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

// Runs the built CLI in its own process group, waits for readyPath, then delivers the signal
// to the group (a terminal Ctrl+C) or to the devpipe pid alone (`kill <pid>`).
async function interruptDevpipe(fixture, commandArguments, { readyPath, signalName, target }) {
  const devpipeEnvironment = {
    ...process.env,
    DEVPIPE_RUN_LOG: fixture.runLogPath,
    DEVPIPE_CLAUDE_BINARY: fixture.fakeClaudePath,
  };
  delete devpipeEnvironment.NODE_TEST_CONTEXT;
  const devpipeProcess = spawn(process.execPath, [devpipeEntryPath, ...commandArguments], {
    cwd: fixture.checkoutDirectory,
    env: devpipeEnvironment,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let combinedOutput = "";
  devpipeProcess.stdout.on("data", (chunk) => (combinedOutput += chunk));
  devpipeProcess.stderr.on("data", (chunk) => (combinedOutput += chunk));
  const exited = new Promise((resolve) => devpipeProcess.on("exit", (code, signal) => resolve({ code, signal })));
  try {
    const ready = await waitForFile(readyPath, 30000);
    assert.ok(ready, `devpipe never reached the interrupt point:\n${combinedOutput}`);
    const signalSentAt = Date.now();
    if (target === "group") process.kill(-devpipeProcess.pid, signalName);
    else devpipeProcess.kill(signalName);
    const exitTimeout = new Promise((resolve) => setTimeout(() => resolve(undefined), 10000).unref());
    const exitResult = await Promise.race([exited, exitTimeout]);
    assert.ok(exitResult, `devpipe did not exit within 10 s of ${signalName}:\n${combinedOutput}`);
    return { ...exitResult, elapsedMs: Date.now() - signalSentAt, combinedOutput };
  } finally {
    try {
      process.kill(-devpipeProcess.pid, "SIGKILL");
    } catch {}
    if (existsSync(fixture.fakeClaudePidPath)) {
      try {
        process.kill(Number(readFileSync(fixture.fakeClaudePidPath, "utf8").trim()), "SIGKILL");
      } catch {}
    }
    devpipeProcess.stdout.destroy();
    devpipeProcess.stderr.destroy();
  }
}

function runLogLines(runLogPath) {
  if (!existsSync(runLogPath)) return [];
  return readFileSync(runLogPath, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

function assertOneInterruptLine(fixture, interruption, expectedOutcome, expectedSpecDirectoryName) {
  assert.equal(
    typeof interruption.code,
    "number",
    `exited by signal ${interruption.signal}, not with a code:\n${interruption.combinedOutput}`,
  );
  assert.notEqual(interruption.code, 0);
  assert.ok(interruption.elapsedMs < 5000, `exit took ${interruption.elapsedMs} ms after the signal`);
  const loggedLines = runLogLines(fixture.runLogPath);
  assert.equal(loggedLines.length, 1, `run log: ${JSON.stringify(loggedLines)}`);
  assert.equal(loggedLines[0].outcome, expectedOutcome);
  assert.equal(loggedLines[0].specDirectoryName, expectedSpecDirectoryName);
}

test("Ctrl+C (SIGINT to the process group) during a setup command logs one interrupt line naming setup and exits non-zero promptly", async () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-interrupt-setup-"));
  const setupStartedPath = join(scratchDirectory, "setup-started");
  // The marker is written by a shell builtin, never `touch`: a shell that takes SIGINT while it
  // waits on a child that exits normally reads the signal as handled and runs on. A signal landing
  // as `touch` exits would then leave `sleep 30` running, and devpipe blocked on it past the deadline.
  const fixture = interruptibleCheckout({ setupCommand: `: > "${setupStartedPath}" && sleep 30 && false` });

  const interruption = await interruptDevpipe(fixture, ["add thing", "--no-interactive"], {
    readyPath: setupStartedPath,
    signalName: "SIGINT",
    target: "group",
  });

  assertOneInterruptLine(fixture, interruption, "error: interrupted by SIGINT during setup", "0001-add-thing");
  assert.deepEqual(runLogLines(fixture.runLogPath)[0].stages, []);
});

test("Ctrl+C (SIGINT to the process group) during an autonomous stage logs one interrupt line naming the node, even though the stage CLI dies too", async () => {
  const fixture = interruptibleCheckout({ resumable: true });

  const interruption = await interruptDevpipe(
    fixture,
    ["--spec", "0001-add-thing", "--from", "plan", "--no-worktree", "--no-interactive"],
    { readyPath: fixture.stageStartedPath, signalName: "SIGINT", target: "group" },
  );

  assertOneInterruptLine(fixture, interruption, "error: interrupted by SIGINT during plan", "0001-add-thing");
});

test("SIGTERM to the devpipe pid during a --stages run logs one interrupt line naming the manual stage", async () => {
  const fixture = interruptibleCheckout({ resumable: true });

  const interruption = await interruptDevpipe(
    fixture,
    ["--spec", "0001-add-thing", "--stages", "research", "--no-worktree", "--no-interactive"],
    { readyPath: fixture.stageStartedPath, signalName: "SIGTERM", target: "pid" },
  );

  assertOneInterruptLine(fixture, interruption, "error: interrupted by SIGTERM during research", "0001-add-thing");
});
