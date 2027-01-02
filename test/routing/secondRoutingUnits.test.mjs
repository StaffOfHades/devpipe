import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// specs/0032 units: the level-3 self-report, the --route-tier flag and its CLI wiring, and the
// second pass's own router prompt.
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const devpipeEntryPath = join(repositoryRoot, "dist", "index.js");
const routerInputModulePath = "../../dist/routing/routerInput.js";
const commandLineModulePath = "../../dist/commandLine.js";
const specRepositoryModulePath = "../../dist/specification/specRepository.js";

test("a self-report on a requirements input reads judged context level 3 (requirements decision 2026-12-10)", async () => {
  const { isRouterSelfReportComplete, parseRouterSelfReport } = await import(routerInputModulePath);
  const selfReport = parseRouterSelfReport(
    "COMPLEXITY: standard\nCONTEXT-LEVEL: 3 — the requirements name every file\nCONTEXT-SUFFICIENCY: enough",
  );
  assert.deepEqual(selfReport, {
    judgedContextLevel: 3,
    contextSufficiency: "enough",
    contextWhy: "the requirements name every file",
  });
  assert.equal(isRouterSelfReportComplete(selfReport), true);
  assert.equal(parseRouterSelfReport("CONTEXT-LEVEL: 4 — beyond the scale").judgedContextLevel, null);
});

test("the usage text documents --route-tier <tier>", async () => {
  const { devpipeUsageText } = await import(commandLineModulePath);
  assert.match(devpipeUsageText, /\[--route-tier <tier>\]/);
});

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

// A resumable spec folder written as code writes it, complexity.md holding a first rating only.
async function checkoutWithFirstRatedSpec() {
  const { ensureSpecRepository, writeSpecFile } = await import(specRepositoryModulePath);
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-route-tier-cli-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const specDirectory = join(checkoutDirectory, "specs", "0001-add-clamp");
  ensureSpecRepository(checkoutDirectory, specDirectory);
  writeSpecFile(specDirectory, "task.md", "Add clamp.\n");
  writeSpecFile(
    specDirectory,
    "complexity.md",
    "COMPLEXITY: deep\nGiven context level: 1\nJudged context level: unreported\nContext sufficiency: unreported\n",
  );
  writeSpecFile(specDirectory, "requirements.md", "# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp bounds a number.\n");
  return checkoutDirectory;
}

function runDevpipeCli(checkoutDirectory, commandLineArguments) {
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-route-tier-cli-scratch-"));
  const cliEnvironment = {
    ...process.env,
    DEVPIPE_HOME: join(scratchDirectory, "home"),
    DEVPIPE_RUN_LOG: join(scratchDirectory, "runs.jsonl"),
    DEVPIPE_OBSERVATIONS_LOG: join(scratchDirectory, "observations.jsonl"),
    DEVPIPE_CLAUDE_BINARY: join(scratchDirectory, "no-model-call-may-start"),
  };
  delete cliEnvironment.NODE_TEST_CONTEXT;
  const cliResult = spawnSync(process.execPath, [devpipeEntryPath, ...commandLineArguments], {
    cwd: checkoutDirectory,
    env: cliEnvironment,
    encoding: "utf8",
    timeout: 60000,
  });
  return { exitCode: cliResult.status, output: `${cliResult.stdout}${cliResult.stderr}` };
}

test("devpipe refuses an invalid --route-tier value before any run starts (AC6a)", async () => {
  const checkoutDirectory = await checkoutWithFirstRatedSpec();
  const { exitCode, output } = runDevpipeCli(checkoutDirectory, [
    "--spec",
    "0001-add-clamp",
    "--from",
    "research",
    "--route-tier",
    "huge",
    "--no-worktree",
  ]);
  assert.notEqual(exitCode, 0, output);
  assert.match(output, /--route-tier must be trivial, standard or deep, got huge/);
});

test("devpipe refuses --route-tier without --spec before a run starts: no spec folder is created (AC6a)", async () => {
  const checkoutDirectory = await checkoutWithFirstRatedSpec();
  const { exitCode, output } = runDevpipeCli(checkoutDirectory, [
    "Add a clamp function",
    "--route-tier",
    "trivial",
    "--no-worktree",
    "--no-interactive",
  ]);
  assert.notEqual(exitCode, 0, output);
  assert.match(output, /--route-tier answers a held second rating, so it requires --spec/);
  assert.deepEqual(readdirSync(join(checkoutDirectory, "specs")), ["0001-add-clamp"]);
});

test("devpipe passes --route-tier to the run, which refuses it on a folder with no held second rating (AC6a)", async () => {
  const checkoutDirectory = await checkoutWithFirstRatedSpec();
  const { exitCode, output } = runDevpipeCli(checkoutDirectory, [
    "--spec",
    "0001-add-clamp",
    "--from",
    "research",
    "--route-tier",
    "trivial",
    "--no-worktree",
    "--no-interactive",
  ]);
  assert.notEqual(exitCode, 0, output);
  assert.doesNotMatch(output, /unrecognized flag/);
  assert.match(output, /--route-tier/);
  assert.match(output, /held/);
});

test("the second pass's prompt names both inputs and the answer lines, and leaves router.md alone (AC1, AC6)", () => {
  const requirementsPrompt = readFileSync(join(repositoryRoot, "prompts", "router-requirements.md"), "utf8");
  assert.match(requirementsPrompt, /First rating/, "names the first-rating input");
  assert.match(requirementsPrompt, /Requirements/, "names the requirements input");
  assert.match(requirementsPrompt, /^COMPLEXITY: <trivial\|standard\|deep>$/m);
  assert.match(requirementsPrompt, /^CONTEXT-LEVEL: .*3/m, "the self-report scale reaches the requirements level");
  assert.match(requirementsPrompt, /^CONTEXT-SUFFICIENCY: <not-enough\|enough\|too-much>$/m);
  const firstPassPrompt = readFileSync(join(repositoryRoot, "prompts", "router.md"), "utf8");
  assert.doesNotMatch(firstPassPrompt, /First rating|requirements\.md/, "the first pass's system prompt is the untouched control");
});
