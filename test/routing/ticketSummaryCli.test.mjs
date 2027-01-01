import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeTrackerClis } from "../helpers/fakeTrackerCli.mjs";

// specs/0031 end to end through the built CLI: `devpipe --issue` fetches, index.ts threads the
// ticket context record into the run, and the real summary call (a fake claude binary) runs
// before the router. Zero tokens: every model call lands on a fake.
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function githubCheckout() {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-cli-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  writeFileSync(join(checkoutDirectory, ".devpipe.json"), JSON.stringify({ tracker: "github" }));
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

const githubFixture = (ticketFields) => ({
  github: {
    repository: "owner/repo",
    issues: {
      "owner/repo#27": { title: "Fetch ticket context", body: "Body of the ticket.", ...ticketFields },
      "owner/repo#31": { title: "Prerequisite", body: "Body of 31." },
    },
    pullRequests: {},
  },
});

// Records every model call's --model argument, then fails it.
function failingFakeClaude() {
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-cli-claude-"));
  const modelLogPath = join(scratchDirectory, "models");
  const fakeClaudePath = join(scratchDirectory, "claude");
  writeFileSync(
    fakeClaudePath,
    `#!/bin/sh\nfor argument in "$@"; do case "$argument" in --model=*) echo "$argument" >> "${modelLogPath}";; esac; done\nexit 1\n`,
    { mode: 0o755 },
  );
  return {
    fakeClaudePath,
    calledModels: () => (existsSync(modelLogPath) ? readFileSync(modelLogPath, "utf8").split("\n").filter(Boolean) : []),
  };
}

function runLogLines(runLogPath) {
  if (!existsSync(runLogPath)) return [];
  return readFileSync(runLogPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function runDevpipeIssue(ticketFields) {
  const fakeClis = installFakeTrackerClis(githubFixture(ticketFields));
  const fakeClaude = failingFakeClaude();
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-summary-cli-log-")), "runs.jsonl");
  try {
    const checkoutDirectory = githubCheckout();
    const devpipeEnvironment = { ...process.env, DEVPIPE_CLAUDE_BINARY: fakeClaude.fakeClaudePath, DEVPIPE_RUN_LOG: runLogPath };
    delete devpipeEnvironment.NODE_TEST_CONTEXT;
    const devpipeRun = spawnSync(process.execPath, [devpipeEntryPath, "--issue", "27", "--no-worktree", "--no-interactive"], {
      cwd: checkoutDirectory,
      env: devpipeEnvironment,
      encoding: "utf8",
      timeout: 120000,
    });
    const combinedOutput = `${devpipeRun.stdout}\n${devpipeRun.stderr}`;
    const specsDirectory = join(checkoutDirectory, "specs");
    const specDirectoryName = existsSync(specsDirectory) ? readdirSync(specsDirectory).find((entry) => /^0001-/.test(entry)) : undefined;
    assert.ok(specDirectoryName, combinedOutput);
    return {
      combinedOutput,
      calledModels: fakeClaude.calledModels(),
      specDirectory: join(specsDirectory, specDirectoryName),
      runLogLines: runLogLines(runLogPath),
    };
  } finally {
    fakeClis.restore();
  }
}

test("`devpipe --issue` on a ticket over the summary trigger calls the summary model before the router, and a failed summary continues to routing (AC1, AC3)", async () => {
  const { summaryTriggerCharacterCount } = await import("../../dist/tracker/tracker.js");
  const { ticketSummaryModelIdentifier } = await import("../../dist/routing/ticketSummary.js");
  const { routerModelIdentifier } = await import("../../dist/routing/router.js");
  const run = runDevpipeIssue({ body: "x".repeat(summaryTriggerCharacterCount + 500) });
  assert.deepEqual(run.calledModels, [`--model=${ticketSummaryModelIdentifier}`, `--model=${routerModelIdentifier}`], run.combinedOutput);
  const summaryLines = run.combinedOutput.split("\n").filter((line) => line.startsWith("issue-summary:"));
  assert.equal(summaryLines.length, 1, run.combinedOutput);
  assert.match(summaryLines[0], /continuing with issue\.md alone$/);
  assert.ok(!existsSync(join(run.specDirectory, "issue-summary.md")));
  assert.equal(run.runLogLines.length, 1);
  assert.equal(run.runLogLines[0].ticketContext.summaryOutcome, "failed");
  assert.equal(run.runLogLines[0].stages[0].stageName, "issue-summary");
});

test("`devpipe --issue` on a ticket with no context makes no summary call; the router is the only model call (AC1b)", async () => {
  const { routerModelIdentifier } = await import("../../dist/routing/router.js");
  const run = runDevpipeIssue({});
  assert.deepEqual(run.calledModels, [`--model=${routerModelIdentifier}`], run.combinedOutput);
  assert.ok(!run.combinedOutput.split("\n").some((line) => line.startsWith("issue-summary:")), run.combinedOutput);
  assert.equal(run.runLogLines.length, 1);
  assert.deepEqual(run.runLogLines[0].ticketContext, {
    omittedCommentCount: 0,
    omittedChildCount: 0,
    omittedLinkedCount: 0,
    omittedRemoteLinkCount: 0,
    truncatedTextCount: 0,
    summaryOutcome: "not-triggered",
    summaryRatio: null,
  });
});

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

test("Ctrl+C during the summary call exits through the interrupt path with one run-log line naming issue-summary (AC3b)", async () => {
  const { summaryTriggerCharacterCount } = await import("../../dist/tracker/tracker.js");
  const fakeClis = installFakeTrackerClis(githubFixture({ body: "x".repeat(summaryTriggerCharacterCount + 500) }));
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-interrupt-"));
  const callStartedPath = join(scratchDirectory, "call-started");
  const fakeClaudePidPath = join(scratchDirectory, "claude.pid");
  const fakeClaudePath = join(scratchDirectory, "claude");
  writeFileSync(fakeClaudePath, `#!/bin/sh\necho $$ > "${fakeClaudePidPath}"\ntouch "${callStartedPath}"\nexec sleep 30\n`, {
    mode: 0o755,
  });
  const runLogPath = join(scratchDirectory, "runs.jsonl");
  const checkoutDirectory = githubCheckout();
  const devpipeEnvironment = { ...process.env, DEVPIPE_CLAUDE_BINARY: fakeClaudePath, DEVPIPE_RUN_LOG: runLogPath };
  delete devpipeEnvironment.NODE_TEST_CONTEXT;
  const devpipeProcess = spawn(process.execPath, [devpipeEntryPath, "--issue", "27", "--no-worktree", "--no-interactive"], {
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
    assert.ok(await waitForFile(callStartedPath, 60000), `the summary call never started:\n${combinedOutput}`);
    process.kill(-devpipeProcess.pid, "SIGINT");
    const exitResult = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(undefined), 10000).unref())]);
    assert.ok(exitResult, `devpipe did not exit within 10 s of SIGINT:\n${combinedOutput}`);
    assert.notEqual(exitResult.code, 0);
    const loggedLines = runLogLines(runLogPath);
    assert.equal(loggedLines.length, 1, JSON.stringify(loggedLines));
    assert.equal(loggedLines[0].outcome, "error: interrupted by SIGINT during issue-summary");
    assert.ok(!combinedOutput.includes("continuing with issue.md alone"), combinedOutput);
  } finally {
    fakeClis.restore();
    try {
      process.kill(-devpipeProcess.pid, "SIGKILL");
    } catch {}
    if (existsSync(fakeClaudePidPath)) {
      try {
        process.kill(Number(readFileSync(fakeClaudePidPath, "utf8").trim()), "SIGKILL");
      } catch {}
    }
    devpipeProcess.stdout.destroy();
    devpipeProcess.stderr.destroy();
  }
});
