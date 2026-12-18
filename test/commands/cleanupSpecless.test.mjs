import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const cleanupModulePath = "../../dist/commands/cleanup.js";
const worktreeModulePath = "../../dist/platform/worktree.js";
const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const mergeRequestUrl = "https://github.com/owner/repo/pull/4";

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function checkout({ setupCommands, committedSummaryName } = {}) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-specless-test-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  if (committedSummaryName) {
    mkdirSync(join(checkoutDirectory, "specs"));
    writeFileSync(join(checkoutDirectory, "specs", committedSummaryName), "# Earlier\n");
  }
  if (setupCommands) writeFileSync(join(checkoutDirectory, ".devpipe.json"), JSON.stringify({ setupCommands }));
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

test("spec-less worktrees: no archive is kept as `no spec folder (run never started)`, named or not; with an archive, today's reasons hold", async () => {
  const { cleanupRuns, formatCleanupDecision } = await import(cleanupModulePath);
  const { archiveRootForRepository, ensureRunWorktree } = await import(worktreeModulePath);
  const checkoutDirectory = checkout();
  const { worktreePath: orphanWorktreePath } = ensureRunWorktree(checkoutDirectory, "0002-orphan");
  ensureRunWorktree(checkoutDirectory, "0003-interrupted-open");
  ensureRunWorktree(checkoutDirectory, "0004-interrupted-unpublished");
  const archiveRoot = archiveRootForRepository(checkoutDirectory);
  mkdirSync(join(archiveRoot, "0003-interrupted-open"), { recursive: true });
  writeFileSync(
    join(archiveRoot, "0003-interrupted-open", "publish.md"),
    `# Publish\n\nPUSHED: devpipe/0003-interrupted-open to origin\nMR: ${mergeRequestUrl}\n`,
  );
  mkdirSync(join(archiveRoot, "0004-interrupted-unpublished"), { recursive: true });
  writeFileSync(join(archiveRoot, "0004-interrupted-unpublished", "requirements.md"), "# Reqs\n");
  const openLookup = () => ({ url: mergeRequestUrl, state: "open" });

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: openLookup });
  const namedDecisions = cleanupRuns(checkoutDirectory, { runNames: ["0002-orphan"], mergeRequestStatusLookup: openLookup });

  const decisionsByName = Object.fromEntries(decisions.map((decision) => [decision.specDirectoryName, decision]));
  assert.equal(decisionsByName["0002-orphan"].action, "kept");
  assert.equal(decisionsByName["0002-orphan"].reason, "no spec folder (run never started)");
  assert.equal(formatCleanupDecision(decisionsByName["0002-orphan"]), "cleanup: 0002-orphan — kept: no spec folder (run never started)");
  assert.equal(namedDecisions.length, 1);
  assert.equal(namedDecisions[0].action, "kept");
  assert.equal(namedDecisions[0].reason, "no spec folder (run never started)");
  assert.equal(decisionsByName["0003-interrupted-open"].action, "kept");
  assert.equal(decisionsByName["0003-interrupted-open"].reason, `MR open: ${mergeRequestUrl}`);
  assert.equal(decisionsByName["0004-interrupted-unpublished"].action, "kept");
  assert.equal(decisionsByName["0004-interrupted-unpublished"].reason, "never published (no publish.md)");
  assert.ok(existsSync(orphanWorktreePath));
  assert.ok(!existsSync(join(archiveRoot, "0002-orphan")));
});

test("cleanup <run> --force on a spec-less run removes worktree and branch, records an archive folder, and the next run never takes its number", async () => {
  const { cleanupRuns } = await import(cleanupModulePath);
  const { archiveRootForRepository, archivedRunNumbers, ensureRunWorktree, existingRunBranchNumbers, worktreesRootForRepository } =
    await import(worktreeModulePath);
  const { runPipeline } = await import(pipelineModulePath);
  process.env.DEVPIPE_RUN_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-run-log-")), "runs.jsonl");
  // With 0002 committed, 0003 is the highest number only while its branch or archive exists:
  // a removal that leaves neither hands 0003 to the next run.
  const checkoutDirectory = checkout({ setupCommands: ["false"], committedSummaryName: "0002-earlier.md" });
  const { worktreePath } = ensureRunWorktree(checkoutDirectory, "0003-orphan");

  const decisions = cleanupRuns(checkoutDirectory, { runNames: ["0003-orphan"], force: true });

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].action, "removed");
  assert.ok(!existsSync(worktreePath));
  assert.deepEqual(existingRunBranchNumbers(checkoutDirectory), []);
  assert.deepEqual(archivedRunNumbers(checkoutDirectory), [3]);
  const cleanupRecordPath = join(archiveRootForRepository(checkoutDirectory), "0003-orphan", "cleanup.md");
  assert.ok(existsSync(cleanupRecordPath));
  const cleanupRecord = readFileSync(cleanupRecordPath, "utf8");
  assert.match(cleanupRecord, /^BRANCH: devpipe\/0003-orphan$/m);
  assert.match(cleanupRecord, /^FORCED: /m);
  assert.match(cleanupRecord, /^RUN-STARTED: no$/m);

  await assert.rejects(runPipeline("next task", checkoutDirectory, { interactiveEnabled: false }), /worktree setup failed/);

  assert.ok(existsSync(join(worktreesRootForRepository(checkoutDirectory), "0004-next-task")));
  assert.ok(!existsSync(join(worktreesRootForRepository(checkoutDirectory), "0003-next-task")));
});
