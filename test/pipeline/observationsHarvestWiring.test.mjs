import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const routerModulePath = "../../dist/routing/router.js";
const ticketsModulePath = "../../dist/commands/tickets.js";
const worktreeModulePath = "../../dist/platform/worktree.js";
const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function resumableCheckout() {
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-harvest-checkout-")));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const specDirectory = join(checkoutDirectory, "specs", "0001-add-thing");
  mkdirSync(specDirectory, { recursive: true });
  writeFileSync(join(specDirectory, "task.md"), "add thing\n");
  writeFileSync(join(specDirectory, "complexity.md"), "COMPLEXITY: standard\n");
  writeFileSync(join(specDirectory, "requirements.md"), "# add thing\n");
  return checkoutDirectory;
}

// A fake Claude CLI that does what a stage's Write plus its checkpoint hook would: the line lands
// in observations.md and is committed to the spec repository under the stage's checkpoint subject.
// It runs in the stage's working directory, so the spec folder is relative to it.
function fakeClaudeWritingObservation({ stageName, observationLine, afterWrite }) {
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-harvest-fake-"));
  const fakeClaudePath = join(scratchDirectory, "fake-claude");
  const stageStartedPath = join(scratchDirectory, "stage-started");
  const fakeClaudePidPath = join(scratchDirectory, "fake-claude.pid");
  const specFolder = "specs/0001-add-thing";
  writeFileSync(
    fakeClaudePath,
    "#!/bin/sh\n" +
      `echo $$ > "${fakeClaudePidPath}"\n` +
      `printf '%s\\n' '${observationLine}' >> ${specFolder}/observations.md\n` +
      `git -C ${specFolder} -c user.name=t -c user.email=t@t add observations.md\n` +
      `git -C ${specFolder} -c user.name=t -c user.email=t@t commit -q --no-verify -m 'agent(${stageName}): checkpoint observations.md'\n` +
      `touch "${stageStartedPath}"\n` +
      afterWrite,
    { mode: 0o755 },
  );
  return { fakeClaudePath, stageStartedPath, fakeClaudePidPath };
}

function failingFakeClaude() {
  const fakeClaudePath = join(mkdtempSync(join(tmpdir(), "devpipe-harvest-fake-")), "fake-claude");
  writeFileSync(fakeClaudePath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return fakeClaudePath;
}

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

// Runs the built CLI in its own process group; with interruptWhenFileExists, Ctrl+C reaches the
// group once the fake stage has written its observation. With stallDevpipeAcrossInterrupt,
// devpipe is stopped while the signal lands, so when it runs again its own signal and the
// stage child's death are both waiting — the order a loaded machine produces now and then.
async function runDevpipe(
  checkoutDirectory,
  commandArguments,
  { fakeClaudePath, observationsLogPath, interruptWhenFileExists, fakeClaudePidPath, stallDevpipeAcrossInterrupt = false },
) {
  const devpipeEnvironment = {
    ...process.env,
    DEVPIPE_OBSERVATIONS_LOG: observationsLogPath,
    DEVPIPE_RUN_LOG: join(mkdtempSync(join(tmpdir(), "devpipe-harvest-runlog-")), "runs.jsonl"),
    DEVPIPE_CLAUDE_BINARY: fakeClaudePath,
  };
  delete devpipeEnvironment.NODE_TEST_CONTEXT;
  const devpipeProcess = spawn(process.execPath, [devpipeEntryPath, ...commandArguments], {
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
    if (interruptWhenFileExists) {
      assert.ok(await waitForFile(interruptWhenFileExists, 30000), `the stage never started:\n${combinedOutput}`);
      if (stallDevpipeAcrossInterrupt) process.kill(devpipeProcess.pid, "SIGSTOP");
      process.kill(-devpipeProcess.pid, "SIGINT");
      if (stallDevpipeAcrossInterrupt) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        process.kill(devpipeProcess.pid, "SIGCONT");
      }
    }
    const exitResult = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(undefined), 60000).unref())]);
    assert.ok(exitResult, `devpipe did not exit:\n${combinedOutput}`);
    return { ...exitResult, combinedOutput };
  } finally {
    try {
      process.kill(-devpipeProcess.pid, "SIGKILL");
    } catch {}
    if (fakeClaudePidPath && existsSync(fakeClaudePidPath)) {
      try {
        process.kill(Number(readFileSync(fakeClaudePidPath, "utf8").trim()), "SIGKILL");
      } catch {}
    }
    devpipeProcess.stdout.destroy();
    devpipeProcess.stderr.destroy();
  }
}

function observationsLogLines(observationsLogPath) {
  if (!existsSync(observationsLogPath)) return [];
  return readFileSync(observationsLogPath, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

const freshObservationsLogPath = () => join(mkdtempSync(join(tmpdir(), "devpipe-harvest-log-")), "observations.jsonl");

test("a pipeline stage that ends by a thrown error still harvests its observation, attributed to it, with the checkout as repository", async () => {
  const { modelForStageAtTier } = await import(routerModulePath);
  const checkoutDirectory = resumableCheckout();
  const observationsLogPath = freshObservationsLogPath();
  const fakeStage = fakeClaudeWritingObservation({
    stageName: "research",
    observationLine: "research: code-search skill missing ast-grep",
    afterWrite: "exit 1\n",
  });

  const runResult = await runDevpipe(checkoutDirectory, ["--spec", "0001-add-thing", "--from", "research", "--no-interactive"], {
    ...fakeStage,
    observationsLogPath,
  });

  assert.notEqual(runResult.code, 0, runResult.combinedOutput);
  const { worktreesRootForRepository } = await import(worktreeModulePath);
  const worktreeSpecDirectory = join(worktreesRootForRepository(checkoutDirectory), "0001-add-thing", "specs", "0001-add-thing");
  assert.ok(existsSync(join(worktreeSpecDirectory, "observations.md")), `the fake research stage never ran:\n${runResult.combinedOutput}`);
  const loggedLines = observationsLogLines(observationsLogPath);
  assert.equal(loggedLines.length, 1, `${JSON.stringify(loggedLines)}\n${runResult.combinedOutput}`);
  assert.equal(loggedLines[0].kind, "observation");
  assert.equal(loggedLines[0].text, "research: code-search skill missing ast-grep");
  assert.equal(loggedLines[0].stage, "research");
  assert.equal(loggedLines[0].model, modelForStageAtTier("research", "standard"));
  assert.equal(loggedLines[0].spec, "0001-add-thing");
  assert.equal(loggedLines[0].repository, checkoutDirectory);
});

test("Ctrl+C during a stage harvests nothing; the next stage's harvest picks the line up, attributed to the interrupted stage", async () => {
  const checkoutDirectory = resumableCheckout();
  const observationsLogPath = freshObservationsLogPath();
  const fakeStage = fakeClaudeWritingObservation({
    stageName: "research",
    observationLine: "research: interrupted mid-thought",
    afterWrite: "exec sleep 30\n",
  });

  const interruptedRun = await runDevpipe(
    checkoutDirectory,
    ["--spec", "0001-add-thing", "--from", "research", "--no-worktree", "--no-interactive"],
    { ...fakeStage, observationsLogPath, interruptWhenFileExists: fakeStage.stageStartedPath },
  );

  assert.notEqual(interruptedRun.code, 0, interruptedRun.combinedOutput);
  assert.equal(existsSync(observationsLogPath), false, "an interrupted stage harvests nothing");

  const resumedRun = await runDevpipe(
    checkoutDirectory,
    ["--spec", "0001-add-thing", "--from", "solution", "--no-worktree", "--no-interactive"],
    { fakeClaudePath: failingFakeClaude(), observationsLogPath },
  );

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.deepEqual(
    loggedLines.map((loggedLine) => [loggedLine.text, loggedLine.stage, loggedLine.model]),
    [["research: interrupted mid-thought", "research", null]],
    resumedRun.combinedOutput,
  );
});

test("Ctrl+C harvests nothing even when the stage's child is seen dead before devpipe's own signal is delivered", async () => {
  const checkoutDirectory = resumableCheckout();
  const observationsLogPath = freshObservationsLogPath();
  const fakeStage = fakeClaudeWritingObservation({
    stageName: "research",
    observationLine: "research: interrupted mid-thought",
    afterWrite: "exec sleep 30\n",
  });

  const interruptedRun = await runDevpipe(
    checkoutDirectory,
    ["--spec", "0001-add-thing", "--from", "research", "--no-worktree", "--no-interactive"],
    { ...fakeStage, observationsLogPath, interruptWhenFileExists: fakeStage.stageStartedPath, stallDevpipeAcrossInterrupt: true },
  );

  assert.equal(interruptedRun.code, 130, interruptedRun.combinedOutput);
  assert.equal(existsSync(observationsLogPath), false, "an interrupted stage harvests nothing");
});

test("a tickets run harvests its document folder's observations as the tickets stage, even when the stage throws", async () => {
  const { runTicketBreakdown } = await import(ticketsModulePath);
  const { modelForStageAtTier } = await import(routerModulePath);
  const repositoryDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-harvest-tickets-")));
  git(repositoryDirectory, "init", "-q", "-b", "main");
  writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify({ tracker: "github" }));
  const documentDirectory = join(repositoryDirectory, "docs", "roadmap");
  mkdirSync(documentDirectory, { recursive: true });
  writeFileSync(join(documentDirectory, "plan.md"), "# Roadmap\n\nShip the thing.\n");
  writeFileSync(join(documentDirectory, "complexity.md"), "COMPLEXITY: standard\n");
  const fakeClaudePath = join(mkdtempSync(join(tmpdir(), "devpipe-harvest-fake-")), "fake-claude");
  writeFileSync(
    fakeClaudePath,
    `#!/bin/sh\nprintf '%s\\n' 'tickets: no way to read tracker labels' >> "${join(documentDirectory, "observations.md")}"\nexit 1\n`,
    { mode: 0o755 },
  );
  const observationsLogPath = freshObservationsLogPath();
  const previousEnvironment = {
    DEVPIPE_OBSERVATIONS_LOG: process.env.DEVPIPE_OBSERVATIONS_LOG,
    DEVPIPE_RUN_LOG: process.env.DEVPIPE_RUN_LOG,
    DEVPIPE_CLAUDE_BINARY: process.env.DEVPIPE_CLAUDE_BINARY,
  };
  process.env.DEVPIPE_OBSERVATIONS_LOG = observationsLogPath;
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-harvest-runlog-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  process.env.DEVPIPE_CLAUDE_BINARY = fakeClaudePath;
  try {
    await assert.rejects(runTicketBreakdown(repositoryDirectory, "docs/roadmap/plan.md"));
    assert.ok(existsSync(join(documentDirectory, "observations.md")), "the fake tickets stage never ran");
  } finally {
    for (const [variableName, previousValue] of Object.entries(previousEnvironment)) {
      if (previousValue === undefined) delete process.env[variableName];
      else process.env[variableName] = previousValue;
    }
  }

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.equal(loggedLines.length, 1, JSON.stringify(loggedLines));
  assert.equal(loggedLines[0].text, "tickets: no way to read tracker labels");
  assert.equal(loggedLines[0].stage, "tickets");
  assert.equal(loggedLines[0].model, modelForStageAtTier("tickets", "standard"));
  assert.equal(loggedLines[0].spec, "roadmap");
  assert.equal(loggedLines[0].repository, repositoryDirectory);

  const runLogLines = readFileSync(runLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(runLogLines.length, 1, "a standalone stage run writes one run log line, failed or not");
  assert.deepEqual(runLogLines[0].manualStages, ["tickets"]);
  assert.equal(runLogLines[0].specDirectoryName, "roadmap");
  assert.equal(runLogLines[0].taskDescription, `ticket breakdown: ${join(documentDirectory, "plan.md")}`);
  assert.equal(runLogLines[0].complexityTier, "standard");
  assert.match(runLogLines[0].outcome, /^error: /);
});
