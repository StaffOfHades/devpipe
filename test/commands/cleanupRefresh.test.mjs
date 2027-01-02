import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanupRuns } from "../../dist/commands/cleanup.js";
import { archiveRootForRepository, ensureRunWorktree, runBranchName } from "../../dist/platform/worktree.js";
import { ensureSpecRepository, specDirectoryPath, writeSpecFile } from "../../dist/specification/specRepository.js";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const cleanupModulePath = "../../dist/commands/cleanup.js";
const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
const mergeRequestUrl = "https://github.com/owner/repo/pull/4";
const mergedLookup = () => ({ url: mergeRequestUrl, state: "merged", mergedAt: "2026-10-25T03:59:25Z" });
const openLookup = () => ({ url: mergeRequestUrl, state: "open" });

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function configureIdentity(directory) {
  git(directory, "config", "user.name", "devpipe-test");
  git(directory, "config", "user.email", "devpipe-test@example.com");
}

function checkoutWithOrigin() {
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-cleanup-refresh-test-")));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  configureIdentity(checkoutDirectory);
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const remoteDirectory = mkdtempSync(join(tmpdir(), "devpipe-cleanup-refresh-remote-"));
  git(remoteDirectory, "init", "-q", "--bare");
  git(checkoutDirectory, "remote", "add", "origin", remoteDirectory);
  return checkoutDirectory;
}

function finishedRun(checkoutDirectory, specDirectoryName, { publish = true } = {}) {
  const { worktreePath } = ensureRunWorktree(checkoutDirectory, specDirectoryName);
  configureIdentity(worktreePath);
  writeFileSync(join(worktreePath, "feature.js"), "feature\n");
  git(worktreePath, "add", "-A");
  git(worktreePath, "commit", "-q", "-m", "agent(implement): checkpoint feature.js");
  git(worktreePath, "push", "-q", "-u", "origin", runBranchName(specDirectoryName));
  const specDirectory = specDirectoryPath(worktreePath, specDirectoryName);
  ensureSpecRepository(checkoutDirectory, specDirectory);
  configureIdentity(specDirectory);
  writeSpecFile(specDirectory, "requirements.md", "# Reqs\n\nDECIDED: thing — because\n");
  if (publish)
    writeSpecFile(
      specDirectory,
      "publish.md",
      `# Publish\n\nPUSHED: ${runBranchName(specDirectoryName)} to origin\nMR: ${mergeRequestUrl}\n`,
    );
  return { worktreePath, specDirectory };
}

// What the publish step left: a copy of the spec folder (its repo included), plus a file the
// spec folder no longer has, committed in the archive, so a refresh that overlays is caught.
function publishTimeArchiveWithStaleFile(checkoutDirectory, specDirectory, specDirectoryName) {
  const archivePath = join(archiveRootForRepository(checkoutDirectory), specDirectoryName);
  mkdirSync(dirname(archivePath), { recursive: true });
  cpSync(specDirectory, archivePath, { recursive: true });
  writeSpecFile(archivePath, "stale.md", "# Stale\n\nremoved from the spec folder since publish\n");
  return archivePath;
}

function archiveSnapshot(archivePath) {
  return {
    entries: readdirSync(archivePath).sort(),
    head: git(archivePath, "rev-parse", "HEAD"),
    status: git(archivePath, "status", "--porcelain"),
  };
}

test("cleanup refreshes an existing archive from the live spec folder, drops stale files, then writes cleanup.md", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const specDirectoryName = "0002-add-thing";
  const { worktreePath, specDirectory } = finishedRun(checkoutDirectory, specDirectoryName);
  const archivePath = publishTimeArchiveWithStaleFile(checkoutDirectory, specDirectory, specDirectoryName);
  writeFileSync(join(specDirectory, "requirements.md"), "# Reqs\n\nDECIDED: thing — because\nhuman note after publish\n");

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup });

  assert.equal(decisions[0].action, "removed");
  assert.equal(decisions[0].archivePath, archivePath);
  assert.ok(!existsSync(join(archivePath, "stale.md")));
  assert.match(readFileSync(join(archivePath, "requirements.md"), "utf8"), /human note after publish/);
  assert.ok(existsSync(join(archivePath, "publish.md")));
  assert.match(readFileSync(join(archivePath, "cleanup.md"), "utf8"), /^MR-STATE: merged$/m);
  assert.match(
    git(archivePath, "log", "--format=%s"),
    /^devpipe: write cleanup\.md\nhuman: edit requirements\.md\ndevpipe: write publish\.md/,
  );
  assert.equal(git(archivePath, "status", "--porcelain"), "");
  assert.ok(!existsSync(worktreePath));
});

test("interrupted cleanup (archive present, spec folder gone) leaves the archive untouched and removes worktree and branch", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const specDirectoryName = "0002-add-thing";
  const { worktreePath, specDirectory } = finishedRun(checkoutDirectory, specDirectoryName);
  const archivePath = join(archiveRootForRepository(checkoutDirectory), specDirectoryName);
  mkdirSync(dirname(archivePath), { recursive: true });
  cpSync(specDirectory, archivePath, { recursive: true });
  writeSpecFile(archivePath, "cleanup.md", "# Cleanup\n\nMR-STATE: merged\n");
  rmSync(specDirectory, { recursive: true, force: true });
  const snapshotBefore = archiveSnapshot(archivePath);

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup });

  assert.equal(decisions[0].action, "removed");
  assert.deepEqual(archiveSnapshot(archivePath), snapshotBefore);
  assert.equal(readFileSync(join(archivePath, "cleanup.md"), "utf8"), "# Cleanup\n\nMR-STATE: merged\n");
  assert.ok(!existsSync(worktreePath));
  assert.equal(git(checkoutDirectory, "branch", "--list", "devpipe/*"), "");
});

test("--dry-run leaves a publish-time archive untouched; the real cleanup then refreshes it", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const specDirectoryName = "0002-add-thing";
  const { specDirectory } = finishedRun(checkoutDirectory, specDirectoryName);
  const archivePath = publishTimeArchiveWithStaleFile(checkoutDirectory, specDirectory, specDirectoryName);
  writeFileSync(join(specDirectory, "requirements.md"), "# Reqs\n\nhuman edit\n");
  const snapshotBefore = archiveSnapshot(archivePath);

  const dryRunDecisions = cleanupRuns(checkoutDirectory, { dryRun: true, mergeRequestStatusLookup: mergedLookup });

  assert.equal(dryRunDecisions[0].action, "would-remove");
  assert.deepEqual(archiveSnapshot(archivePath), snapshotBefore);
  assert.ok(!existsSync(join(archivePath, "cleanup.md")));
  assert.notEqual(git(specDirectory, "status", "--porcelain"), "");

  cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup });

  assert.ok(!existsSync(join(archivePath, "stale.md")));
  assert.ok(existsSync(join(archivePath, "cleanup.md")));
});

test("a kept run's publish-time archive is not refreshed; once its MR merges, cleanup refreshes it", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const specDirectoryName = "0002-add-thing";
  const { worktreePath, specDirectory } = finishedRun(checkoutDirectory, specDirectoryName);
  const archivePath = publishTimeArchiveWithStaleFile(checkoutDirectory, specDirectory, specDirectoryName);
  writeFileSync(join(specDirectory, "requirements.md"), "# Reqs\n\nhuman edit\n");
  const snapshotBefore = archiveSnapshot(archivePath);

  const keptDecisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: openLookup });

  assert.equal(keptDecisions[0].action, "kept");
  assert.deepEqual(archiveSnapshot(archivePath), snapshotBefore);
  assert.ok(existsSync(worktreePath));

  cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup });

  assert.ok(!existsSync(join(archivePath, "stale.md")));
  assert.ok(existsSync(join(archivePath, "cleanup.md")));
});

test("cleanupExitCode: 1 when there is no run worktree, 0 when runs were kept or removed", async () => {
  const { cleanupExitCode } = await import(cleanupModulePath);

  assert.equal(cleanupExitCode([]), 1);
  assert.equal(cleanupExitCode([{ specDirectoryName: "0002-a", action: "kept", reason: "MR open: x" }]), 0);
  assert.equal(
    cleanupExitCode([{ specDirectoryName: "0002-a", action: "removed", reason: "forced", archivePath: "/a", formatFindings: [] }]),
    0,
  );
});

test("devpipe cleanup exits 1 with the nothing-to-do line and no stack trace when no run worktree exists; 0 when every run is kept", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const runCleanup = (...cleanupArguments) =>
    spawnSync(process.execPath, [devpipeEntryPath, "cleanup", ...cleanupArguments], {
      cwd: checkoutDirectory,
      env: process.env,
      encoding: "utf8",
    });

  const nothingToDo = runCleanup();

  assert.equal(nothingToDo.status, 1);
  assert.match(nothingToDo.stdout, /no run worktrees/);
  assert.doesNotMatch(nothingToDo.stderr, /Error|\n\s+at /);

  finishedRun(checkoutDirectory, "0002-unpublished", { publish: false });
  const allKept = runCleanup();

  assert.equal(allKept.status, 0);
  assert.match(allKept.stdout, /kept: never published/);

  const namedMissing = runCleanup("0009-missing");

  assert.notEqual(namedMissing.status, 0);
  assert.match(namedMissing.stderr, /no run worktree for 0009-missing/);
});
