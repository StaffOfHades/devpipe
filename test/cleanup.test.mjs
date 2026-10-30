import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupRuns, formatCleanupDecision, listRunWorkspaces, mergeRequestUrlFromPublish } from "../dist/cleanup.js";
import { ensureSpecRepository, specDirectoryPath, writeSpecFile } from "../dist/specRepository.js";
import { archiveRootForRepository, archivedRunNumbers, ensureRunWorktree, runBranchName } from "../dist/worktree.js";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const mergeRequestUrl = "https://github.com/owner/repo/pull/4";

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function configureIdentity(directory) {
  git(directory, "config", "user.name", "devpipe-test");
  git(directory, "config", "user.email", "devpipe-test@example.com");
}

function checkoutWithOrigin() {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-cleanup-test-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  configureIdentity(checkoutDirectory);
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const remoteDirectory = mkdtempSync(join(tmpdir(), "devpipe-cleanup-remote-"));
  git(remoteDirectory, "init", "-q", "--bare");
  git(checkoutDirectory, "remote", "add", "origin", remoteDirectory);
  return checkoutDirectory;
}

// A finished run: worktree on its branch, one pushed code commit, a spec repo with
// requirements.md and the publish.md that names the MR.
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
  if (publish) writeSpecFile(specDirectory, "publish.md", `# Publish\n\nPUSHED: ${runBranchName(specDirectoryName)} to origin\nMR: ${mergeRequestUrl}\n`);
  return { worktreePath, specDirectory };
}

const mergedLookup = () => ({ url: mergeRequestUrl, state: "merged", mergedAt: "2026-10-25T03:59:25Z" });
const openLookup = () => ({ url: mergeRequestUrl, state: "open" });

function excludeLines(checkoutDirectory) {
  return readFileSync(join(checkoutDirectory, ".git", "info", "exclude"), "utf8").split("\n");
}

test("publish.md: the MR line yields the URL; a PUSH-SKIPPED document yields nothing", () => {
  assert.equal(mergeRequestUrlFromPublish(`# Publish\n\nPUSHED: x to origin\nMR: ${mergeRequestUrl}\n`), mergeRequestUrl);
  assert.equal(mergeRequestUrlFromPublish("# Publish\n\nPUSH-SKIPPED: no origin remote\n"), undefined);
  assert.equal(mergeRequestUrlFromPublish("# Publish\n\nPUSHED: x to origin\nMR-SKIPPED: gh failed\n"), undefined);
});

test("a merged, clean run is archived with its history and cleanup.md, then worktree, branch and exclude line go", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const specDirectoryName = "0002-add-thing";
  const { worktreePath, specDirectory } = finishedRun(checkoutDirectory, specDirectoryName);
  writeFileSync(join(specDirectory, "requirements.md"), "# Reqs\n\nDECIDED: thing — because\nhuman note\n");
  const archivedAt = new Date("2026-10-30T12:00:00Z");

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup, now: () => archivedAt });

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].action, "removed");
  assert.match(decisions[0].reason, /MR merged 2026-10-25/);
  const archivePath = join(archiveRootForRepository(checkoutDirectory), specDirectoryName);
  assert.equal(decisions[0].archivePath, archivePath);
  assert.ok(existsSync(join(archivePath, "requirements.md")));
  assert.ok(existsSync(join(archivePath, "publish.md")));
  const archiveLog = git(archivePath, "log", "--format=%s");
  assert.match(archiveLog, /^devpipe: write cleanup\.md\nhuman: edit requirements\.md\ndevpipe: write publish\.md/);
  const cleanupMarkdown = readFileSync(join(archivePath, "cleanup.md"), "utf8");
  assert.match(cleanupMarkdown, /^ARCHIVED-AT: 2026-10-30T12:00:00\.000Z$/m);
  assert.match(cleanupMarkdown, new RegExp(`^MR: ${mergeRequestUrl}$`, "m"));
  assert.match(cleanupMarkdown, /^MR-STATE: merged$/m);
  assert.match(cleanupMarkdown, /^MERGED-AT: 2026-10-25T03:59:25Z$/m);
  assert.match(cleanupMarkdown, /^BRANCH: devpipe\/0002-add-thing$/m);
  assert.match(cleanupMarkdown, /^BRANCH-HEAD: [0-9a-f]{40}$/m);
  assert.doesNotMatch(cleanupMarkdown, /FORCED/);
  assert.match(cleanupMarkdown, /^SPEC-FORMAT: unknown$/m);
  assert.match(cleanupMarkdown, /^DEVPIPE-COMMIT: ([0-9a-f]{7,}|unknown)$/m);
  assert.match(cleanupMarkdown, /^FORMAT-LINT: clean$/m);
  assert.deepEqual(decisions[0].formatFindings, []);

  assert.ok(!existsSync(worktreePath));
  assert.equal(git(checkoutDirectory, "branch", "--list", "devpipe/*"), "");
  assert.ok(!excludeLines(checkoutDirectory).includes(`/specs/${specDirectoryName}/`));
  assert.deepEqual(listRunWorkspaces(checkoutDirectory), []);
  assert.deepEqual(archivedRunNumbers(checkoutDirectory), [2]);
  assert.match(formatCleanupDecision(decisions[0]), /archived and removed/);
});

test("open, unpublished, dirty and ahead-of-origin runs are kept with a reason and left intact", () => {
  const checkoutDirectory = checkoutWithOrigin();
  finishedRun(checkoutDirectory, "0002-open-mr");
  finishedRun(checkoutDirectory, "0003-unpublished", { publish: false });
  const dirtyRun = finishedRun(checkoutDirectory, "0004-dirty");
  writeFileSync(join(dirtyRun.worktreePath, "feature.js"), "edited after merge\n");
  const aheadRun = finishedRun(checkoutDirectory, "0005-ahead");
  writeFileSync(join(aheadRun.worktreePath, "more.js"), "more\n");
  git(aheadRun.worktreePath, "add", "-A");
  git(aheadRun.worktreePath, "commit", "-q", "-m", "unpushed");
  const lookup = (_repository, url) => (url === mergeRequestUrl ? mergedLookup() : openLookup());
  writeSpecFile(
    specDirectoryPath(ensureRunWorktree(checkoutDirectory, "0002-open-mr").worktreePath, "0002-open-mr"),
    "publish.md",
    "# Publish\n\nPUSHED: x to origin\nMR: https://github.com/owner/repo/pull/9\n",
  );

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: lookup });

  const reasons = Object.fromEntries(decisions.map((decision) => [decision.specDirectoryName, decision]));
  assert.equal(reasons["0002-open-mr"].action, "kept");
  assert.match(reasons["0002-open-mr"].reason, /MR open/);
  assert.equal(reasons["0003-unpublished"].action, "kept");
  assert.match(reasons["0003-unpublished"].reason, /never published/);
  assert.equal(reasons["0004-dirty"].action, "kept");
  assert.match(reasons["0004-dirty"].reason, /uncommitted changes/);
  assert.equal(reasons["0005-ahead"].action, "kept");
  assert.match(reasons["0005-ahead"].reason, /1 commit\(s\) ahead of origin/);
  assert.equal(listRunWorkspaces(checkoutDirectory).length, 4);
  assert.ok(!existsSync(archiveRootForRepository(checkoutDirectory)));
  assert.match(formatCleanupDecision(reasons["0004-dirty"]), /kept: worktree has uncommitted changes/);
});

test("--dry-run reports the decision and changes nothing", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const { worktreePath } = finishedRun(checkoutDirectory, "0002-add-thing");

  const decisions = cleanupRuns(checkoutDirectory, { dryRun: true, mergeRequestStatusLookup: mergedLookup });

  assert.equal(decisions[0].action, "would-remove");
  assert.ok(existsSync(worktreePath));
  assert.equal(git(checkoutDirectory, "branch", "--list", "devpipe/*"), "+ devpipe/0002-add-thing");
  assert.ok(!existsSync(archiveRootForRepository(checkoutDirectory)));
  assert.match(formatCleanupDecision(decisions[0]), /would archive and remove/);
});

test("cleanup.md records the run's format version and lint findings, printed under the decision", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const { specDirectory } = finishedRun(checkoutDirectory, "0002-add-thing");
  writeSpecFile(specDirectory, "base-commit.md", "BASE-COMMIT: 0123abcd\nSPEC-FORMAT: 1\nDEVPIPE-COMMIT: abc1234\n");
  writeSpecFile(specDirectory, "review.md", "# Review\n\nno verdict here\n");

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup });

  const cleanupMarkdown = readFileSync(join(decisions[0].archivePath, "cleanup.md"), "utf8");
  assert.match(cleanupMarkdown, /^SPEC-FORMAT: 1$/m);
  assert.match(cleanupMarkdown, /^FORMAT-LINT: review\.md — no VERDICT: line$/m);
  assert.doesNotMatch(cleanupMarkdown, /FORMAT-LINT: clean/);
  assert.deepEqual(decisions[0].formatFindings, [{ fileName: "review.md", finding: "no VERDICT: line" }]);
  assert.match(formatCleanupDecision(decisions[0]), /\n  format: review\.md — no VERDICT: line$/);
});

test("--force removes only a named run regardless of MR state and dirty worktree, and records FORCED", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const forcedRun = finishedRun(checkoutDirectory, "0002-abandoned");
  writeFileSync(join(forcedRun.worktreePath, "feature.js"), "half done\n");
  const otherRun = finishedRun(checkoutDirectory, "0003-other");

  assert.throws(() => cleanupRuns(checkoutDirectory, { force: true, mergeRequestStatusLookup: openLookup }), /named runs/);
  assert.throws(
    () => cleanupRuns(checkoutDirectory, { runNames: ["0009-missing"], mergeRequestStatusLookup: openLookup }),
    /no run worktree for 0009-missing/,
  );

  const decisions = cleanupRuns(checkoutDirectory, {
    runNames: ["0002-abandoned"],
    force: true,
    mergeRequestStatusLookup: openLookup,
  });

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].action, "removed");
  assert.equal(decisions[0].reason, "forced");
  const cleanupMarkdown = readFileSync(join(decisions[0].archivePath, "cleanup.md"), "utf8");
  assert.match(cleanupMarkdown, /^MR-STATE: open$/m);
  assert.match(cleanupMarkdown, /^FORCED: /m);
  assert.ok(!existsSync(forcedRun.worktreePath));
  assert.ok(existsSync(otherRun.worktreePath));
  assert.equal(git(checkoutDirectory, "branch", "--list", "devpipe/*"), "+ devpipe/0003-other");
});

test("a run with an archive but a surviving worktree (interrupted cleanup) is removed without copying again", () => {
  const checkoutDirectory = checkoutWithOrigin();
  const { worktreePath } = finishedRun(checkoutDirectory, "0002-add-thing");
  const archivePath = join(archiveRootForRepository(checkoutDirectory), "0002-add-thing");
  execFileSync("mkdir", ["-p", archivePath]);
  writeFileSync(join(archivePath, "marker.md"), "earlier archive\n");

  const decisions = cleanupRuns(checkoutDirectory, { mergeRequestStatusLookup: mergedLookup });

  assert.equal(decisions[0].action, "removed");
  assert.ok(!existsSync(worktreePath));
  assert.ok(existsSync(join(archivePath, "marker.md")));
  assert.ok(!existsSync(join(archivePath, "publish.md")));
});
