import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  archiveSpecFolder,
  collectHumanSpecEdits,
  ensureSpecRepository,
  humanEditNotice,
  migrateLegacySpecLayout,
  specDirectoryPath,
  writeSpecFile,
} from "../../dist/specification/specRepository.js";
import { createBashSpecCheckpointHook, createGitCheckpointHook } from "../../dist/stage/hooks.js";

const specDirectoryName = "0002-add-thing";

function git(repositoryDirectory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" }).toString().trim();
}

function checkoutWithSpecRepository() {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-specs-test-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const specDirectory = specDirectoryPath(checkoutDirectory, specDirectoryName);
  ensureSpecRepository(checkoutDirectory, specDirectory);
  git(specDirectory, "config", "user.name", "devpipe-test");
  git(specDirectory, "config", "user.email", "devpipe-test@example.com");
  return { checkoutDirectory, specDirectory };
}

function agentWrite(stageName, workingDirectory, specDirectory, absoluteFilePath, fileContent) {
  writeFileSync(absoluteFilePath, fileContent);
  return createGitCheckpointHook(stageName, workingDirectory, specDirectory)({ tool_input: { file_path: absoluteFilePath } });
}

test("working specs never show up in the project repository, and the exclude line is idempotent", () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  writeFileSync(join(specDirectory, "requirements.md"), "reqs\n");
  ensureSpecRepository(checkoutDirectory, specDirectory);
  assert.equal(git(checkoutDirectory, "status", "--short"), "");
  const excludeLines = readFileSync(join(checkoutDirectory, ".git", "info", "exclude"), "utf8").split("\n");
  assert.equal(excludeLines.filter((line) => line === `/specs/${specDirectoryName}/`).length, 1);
});

// GIT_TRACE writes to stderr.
function commitStartsBackgroundMaintenance(repositoryDirectory) {
  writeFileSync(join(repositoryDirectory, `probe-${process.hrtime.bigint()}.md`), "probe\n");
  git(repositoryDirectory, "add", "-A");
  const tracedCommit = spawnSync("git", ["commit", "-q", "-m", "probe"], {
    cwd: repositoryDirectory,
    env: { ...process.env, GIT_TRACE: "1" },
    encoding: "utf8",
  });
  assert.equal(tracedCommit.status, 0, tracedCommit.stderr);
  assert.match(tracedCommit.stderr, /trace: /, "the commit left no trace to read");
  return /maintenance run/.test(tracedCommit.stderr);
}

test("a spec repository never starts git's background maintenance after a commit: new, adopted on resume, or met first at archive time", () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  assert.equal(git(specDirectory, "config", "maintenance.auto"), "false");
  assert.equal(commitStartsBackgroundMaintenance(specDirectory), false);

  // A repository made before this setting existed does start it, and a resumed run sets it.
  git(specDirectory, "config", "--unset", "maintenance.auto");
  assert.equal(commitStartsBackgroundMaintenance(specDirectory), true, "the trace check cannot see a maintenance run");
  ensureSpecRepository(checkoutDirectory, specDirectory);
  assert.equal(git(specDirectory, "config", "maintenance.auto"), "false");

  // Cleanup archives a run that was never resumed, and commits human edits just before the copy.
  git(specDirectory, "config", "--unset", "maintenance.auto");
  writeFileSync(join(specDirectory, "requirements.md"), "human edit\n");
  const archivePath = join(mkdtempSync(join(tmpdir(), "devpipe-specs-archive-")), specDirectoryName);
  archiveSpecFolder(specDirectory, archivePath);
  assert.equal(git(specDirectory, "config", "maintenance.auto"), "false");
  assert.equal(git(archivePath, "log", "-1", "--format=%s"), "human: edit requirements.md");
  assert.equal(commitStartsBackgroundMaintenance(archivePath), false);
});

test("the maintenance setting never reaches the project repository when the spec folder's .git is not a repository", () => {
  const { checkoutDirectory } = checkoutWithSpecRepository();
  const brokenSpecDirectory = specDirectoryPath(checkoutDirectory, "0003-init-killed");
  mkdirSync(join(brokenSpecDirectory, ".git"), { recursive: true });

  ensureSpecRepository(checkoutDirectory, brokenSpecDirectory);

  assert.throws(() => git(checkoutDirectory, "config", "--local", "maintenance.auto"));
});

test("a spec repository whose config cannot be written still resumes and archives", () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  git(specDirectory, "config", "--unset", "maintenance.auto");
  writeFileSync(join(specDirectory, ".git", "config.lock"), "");
  writeFileSync(join(specDirectory, "requirements.md"), "human edit\n");
  const archivePath = join(mkdtempSync(join(tmpdir(), "devpipe-specs-archive-")), specDirectoryName);

  ensureSpecRepository(checkoutDirectory, specDirectory);
  archiveSpecFolder(specDirectory, archivePath);

  assert.equal(git(archivePath, "log", "-1", "--format=%s"), "human: edit requirements.md");
  assert.ok(!existsSync(join(archivePath, ".git", "config.lock")));
});

test("an archive copy leaves git's lock files behind and keeps a lockfile that is spec content", () => {
  const { specDirectory } = checkoutWithSpecRepository();
  writeFileSync(join(specDirectory, ".git", "objects", "maintenance.lock"), "");
  mkdirSync(join(specDirectory, "stage-leftovers", "review"), { recursive: true });
  writeFileSync(join(specDirectory, "stage-leftovers", "review", "yarn.lock"), "# yarn lockfile v1\n");
  const archivePath = join(mkdtempSync(join(tmpdir(), "devpipe-specs-archive-")), specDirectoryName);

  archiveSpecFolder(specDirectory, archivePath);

  assert.ok(existsSync(join(archivePath, ".git", "objects")));
  assert.ok(!existsSync(join(archivePath, ".git", "objects", "maintenance.lock")));
  assert.equal(readFileSync(join(archivePath, "stage-leftovers", "review", "yarn.lock"), "utf8"), "# yarn lockfile v1\n");
  assert.equal(git(archivePath, "status", "--porcelain"), "");
});

test("agent writes are checkpointed in the repository that owns the file; audit.log is never committed", async () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  await agentWrite("plan", checkoutDirectory, specDirectory, join(specDirectory, "requirements.md"), "reqs\n");
  await agentWrite("implement", checkoutDirectory, specDirectory, join(checkoutDirectory, "thing.js"), "thing\n");
  writeFileSync(join(specDirectory, "audit.log"), "modified requirements.md\n");

  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "agent(plan): checkpoint requirements.md");
  assert.equal(git(checkoutDirectory, "log", "-1", "--format=%s"), "agent(implement): checkpoint thing.js");
  assert.doesNotMatch(git(checkoutDirectory, "ls-files"), /requirements\.md/);
  assert.doesNotMatch(git(specDirectory, "ls-files"), /audit\.log/);
  assert.equal(collectHumanSpecEdits(specDirectory), undefined);
});

test("a write reported under the resolved path still routes to the spec repo held under a symlinked path", async () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  const symlinkedCheckout = join(mkdtempSync(join(tmpdir(), "devpipe-symlink-")), "checkout");
  symlinkSync(checkoutDirectory, symlinkedCheckout);
  const symlinkedSpecDirectory = join(symlinkedCheckout, "specs", specDirectoryName);
  await agentWrite("plan", symlinkedCheckout, symlinkedSpecDirectory, join(realpathSync(specDirectory), "requirements.md"), "reqs\n");
  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "agent(plan): checkpoint requirements.md");
  assert.equal(collectHumanSpecEdits(symlinkedSpecDirectory), undefined);
});

test("code-written spec files are committed on write, so they are never mistaken for human edits", () => {
  const { specDirectory } = checkoutWithSpecRepository();
  writeSpecFile(specDirectory, "complexity.md", "COMPLEXITY: standard\n");
  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "devpipe: write complexity.md");
  assert.equal(collectHumanSpecEdits(specDirectory), undefined);
});

test("a hand edit between stages is committed as human and becomes a prompt notice", async () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  await agentWrite("plan", checkoutDirectory, specDirectory, join(specDirectory, "requirements.md"), "AC-1: add thing\n");
  writeFileSync(join(specDirectory, "requirements.md"), "AC-1: add thing, rounding down\n");

  const humanSpecEdits = collectHumanSpecEdits(specDirectory);
  assert.deepEqual(humanSpecEdits.changedFiles, ["requirements.md"]);
  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "human: edit requirements.md");
  const notice = humanEditNotice(humanSpecEdits, specDirectory);
  assert.match(notice, /requirements\.md/);
  assert.match(notice, /\+AC-1: add thing, rounding down/);
  assert.equal(collectHumanSpecEdits(specDirectory), undefined);
});

test("a hand edit made while a stage runs stays out of that stage's checkpoint", async () => {
  const { checkoutDirectory, specDirectory } = checkoutWithSpecRepository();
  await agentWrite("plan", checkoutDirectory, specDirectory, join(specDirectory, "requirements.md"), "reqs\n");
  writeFileSync(join(specDirectory, "requirements.md"), "reqs, edited by hand mid-stage\n");
  await agentWrite("research", checkoutDirectory, specDirectory, join(specDirectory, "research.md"), "research\n");

  assert.deepEqual(git(specDirectory, "show", "--name-only", "--format=", "HEAD").split("\n"), ["research.md"]);
  assert.deepEqual(collectHumanSpecEdits(specDirectory).changedFiles, ["requirements.md"]);
});

test("spec files the agent writes through Bash are checkpointed only when the command names the spec folder", async () => {
  const { specDirectory } = checkoutWithSpecRepository();
  const bashCheckpoint = createBashSpecCheckpointHook("implement", specDirectory);
  writeFileSync(join(specDirectory, "requirements.md"), "edited by hand\n");
  await bashCheckpoint({ tool_input: { command: "npm test" } });
  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "devpipe: start working spec repository");

  await bashCheckpoint({ tool_input: { command: `cat > specs/${specDirectoryName}/implementation-notes.md <<'EOF'` } });
  assert.equal(git(specDirectory, "log", "-1", "--format=%s"), "agent(implement): checkpoint spec files written via Bash");
  assert.equal(collectHumanSpecEdits(specDirectory), undefined);
});

test("a long hand edit is named but its diff is left out of the notice", () => {
  const notice = humanEditNotice({ changedFiles: ["research.md"], diff: "x".repeat(5000) }, "/specs/0002");
  assert.match(notice, /\/specs\/0002\/research\.md/);
  assert.match(notice, /too long to include; re-read the files/);
});

function legacyRunWorktree({ trackSpecs }) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-legacy-checkout-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  git(checkoutDirectory, "commit", "-q", "--allow-empty", "-m", "base");
  const worktreeDirectory = join(mkdtempSync(join(tmpdir(), "devpipe-legacy-worktrees-")), specDirectoryName);
  git(checkoutDirectory, "worktree", "add", "-q", "-b", `devpipe/${specDirectoryName}`, worktreeDirectory);
  const legacySpecRoot = trackSpecs ? worktreeDirectory : checkoutDirectory;
  mkdirSync(join(legacySpecRoot, "specs", specDirectoryName), { recursive: true });
  writeFileSync(join(legacySpecRoot, "specs", specDirectoryName, "requirements.md"), "reqs\n");
  writeFileSync(join(worktreeDirectory, "thing.js"), "thing\n");
  git(worktreeDirectory, "add", "-A");
  git(worktreeDirectory, "commit", "-q", "-m", "agent(implement): checkpoint thing.js");
  return { checkoutDirectory, worktreeDirectory };
}

test("a pre-0017 spec folder tracked on the branch is untracked in one commit and stays in the worktree", () => {
  const { checkoutDirectory, worktreeDirectory } = legacyRunWorktree({ trackSpecs: true });
  assert.equal(migrateLegacySpecLayout(checkoutDirectory, worktreeDirectory, specDirectoryName), "untracked-on-branch");
  assert.equal(readFileSync(join(worktreeDirectory, "specs", specDirectoryName, "requirements.md"), "utf8"), "reqs\n");
  assert.equal(git(worktreeDirectory, "log", "-1", "--format=%s"), "devpipe: stop tracking working specs (specs/0017)");
  assert.deepEqual(git(worktreeDirectory, "ls-files").split("\n"), ["thing.js"]);
  ensureSpecRepository(worktreeDirectory, specDirectoryPath(worktreeDirectory, specDirectoryName));
  assert.equal(git(worktreeDirectory, "status", "--short"), "");
  assert.equal(migrateLegacySpecLayout(checkoutDirectory, worktreeDirectory, specDirectoryName), undefined);
});

test("a spec folder from 0017's checkout layout moves into the worktree", () => {
  const { checkoutDirectory, worktreeDirectory } = legacyRunWorktree({ trackSpecs: false });
  assert.equal(migrateLegacySpecLayout(checkoutDirectory, worktreeDirectory, specDirectoryName), "moved-from-checkout");
  assert.equal(readFileSync(join(worktreeDirectory, "specs", specDirectoryName, "requirements.md"), "utf8"), "reqs\n");
  assert.equal(existsSync(join(checkoutDirectory, "specs", specDirectoryName)), false);
  ensureSpecRepository(worktreeDirectory, specDirectoryPath(worktreeDirectory, specDirectoryName));
  assert.equal(git(worktreeDirectory, "status", "--short"), "");
  assert.equal(git(checkoutDirectory, "status", "--short"), "");
});

test("non-owning stages checkpoint only the file they wrote; each review round starts without review.md", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, existsSync, readFileSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createGitCheckpointHook } = await import("../../dist/stage/hooks.js");
  const { ensureSpecRepository, retirePreviousReview, uncommittedRepositoryEntries, commitAllRepositoryChanges } = await import(
    "../../dist/specification/specRepository.js"
  );
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-sweep-test-"));
  const gitHere = (...gitArguments) => execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" }).toString().trim();
  gitHere("init", "--quiet");
  gitHere("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "base");
  const specDirectory = join(repositoryDirectory, "specs", "0001-x");
  ensureSpecRepository(repositoryDirectory, specDirectory);
  mkdirSync(join(repositoryDirectory, "specs"), { recursive: true });
  writeFileSync(join(repositoryDirectory, "scratch-probe.test.js"), "reviewer probe\n");
  writeFileSync(join(repositoryDirectory, "specs", "0001-x.md"), "summary\n");
  await createGitCheckpointHook(
    "merge-request",
    repositoryDirectory,
    specDirectory,
    false,
  )({
    tool_input: { file_path: join(repositoryDirectory, "specs", "0001-x.md") },
  });
  assert.equal(gitHere("show", "--name-only", "--format=", "HEAD"), "specs/0001-x.md");
  assert.deepEqual(uncommittedRepositoryEntries(repositoryDirectory), ["?? scratch-probe.test.js"]);
  assert.equal(commitAllRepositoryChanges(repositoryDirectory, "agent(implement): checkpoint changes made via Bash"), true);
  assert.deepEqual(uncommittedRepositoryEntries(repositoryDirectory), []);

  assert.deepEqual(retirePreviousReview(specDirectory), []);
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: REQUEST_CHANGES\n");
  assert.deepEqual(retirePreviousReview(specDirectory), ["review-round-1.md"]);
  assert.equal(existsSync(join(specDirectory, "review.md")), false);
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: APPROVE\n");
  assert.deepEqual(retirePreviousReview(specDirectory), ["review-round-2.md"]);
  assert.equal(readFileSync(join(specDirectory, "review-round-1.md"), "utf8"), "VERDICT: REQUEST_CHANGES\n");
});

test("the review map retires with review.md under the same round number, even when review.md is absent", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, existsSync, readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ensureSpecRepository, retirePreviousReview } = await import("../../dist/specification/specRepository.js");
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-map-retire-test-"));
  execFileSync("git", ["init", "--quiet"], { cwd: repositoryDirectory });
  const specDirectory = join(repositoryDirectory, "specs", "0001-x");
  ensureSpecRepository(repositoryDirectory, specDirectory);
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: APPROVE\n");
  writeFileSync(join(specDirectory, "review-tier-1.md"), "# Tier 1\n");
  writeFileSync(join(specDirectory, "review-coverage.md"), "# Coverage\n");
  assert.deepEqual(retirePreviousReview(specDirectory), ["review-round-1.md", "review-tier-1-round-1.md", "review-coverage-round-1.md"]);
  writeFileSync(join(specDirectory, "review-tier-2.md"), "# Tier 2\n");
  assert.deepEqual(retirePreviousReview(specDirectory), ["review-tier-2-round-2.md"]);
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: APPROVE\n");
  assert.deepEqual(retirePreviousReview(specDirectory), ["review-round-3.md"]);
  assert.equal(existsSync(join(specDirectory, "review-tier-1.md")), false);
  const retiredRounds = readdirSync(specDirectory).filter((fileName) => /^review-round-\d+\.md$/.test(fileName));
  assert.deepEqual(retiredRounds.sort(), ["review-round-1.md", "review-round-3.md"]);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: specDirectory }).toString(), "");
});

test("what a non-owning stage left in the worktree is set aside in the spec folder and the tree restored", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, existsSync, readFileSync, mkdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ensureSpecRepository, setAsideStageLeftovers, uncommittedRepositoryEntries } = await import(
    "../../dist/specification/specRepository.js"
  );
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-leftovers-test-"));
  const gitHere = (...gitArguments) => execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" }).toString().trim();
  gitHere("init", "--quiet");
  writeFileSync(join(repositoryDirectory, "calculator.js"), "export const add = (a, b) => a + b;\n");
  writeFileSync(join(repositoryDirectory, "notes.txt"), "tracked\n");
  gitHere("add", "-A");
  gitHere("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "base");
  const specDirectory = join(repositoryDirectory, "specs", "0001-x");
  ensureSpecRepository(repositoryDirectory, specDirectory);
  writeFileSync(join(repositoryDirectory, "coverage.out"), "left by validate, before the stage\n");
  const entriesBeforeStage = uncommittedRepositoryEntries(repositoryDirectory);

  writeFileSync(join(repositoryDirectory, "calculator.js"), "export const add = () => 0;\n");
  rmSync(join(repositoryDirectory, "notes.txt"));
  mkdirSync(join(repositoryDirectory, "probes"));
  writeFileSync(join(repositoryDirectory, "probes", "edge.test.js"), "probe\n");
  writeFileSync(join(repositoryDirectory, "staged.js"), "staged\n");
  gitHere("add", "staged.js");

  const leftoverPaths = setAsideStageLeftovers(repositoryDirectory, specDirectory, "review", entriesBeforeStage);
  assert.deepEqual([...leftoverPaths].sort(), ["calculator.js", "notes.txt", "probes/", "staged.js"]);
  assert.deepEqual(uncommittedRepositoryEntries(repositoryDirectory), entriesBeforeStage);
  assert.equal(readFileSync(join(repositoryDirectory, "calculator.js"), "utf8"), "export const add = (a, b) => a + b;\n");
  assert.equal(existsSync(join(repositoryDirectory, "notes.txt")), true);
  const leftoversDirectory = join(specDirectory, "stage-leftovers");
  assert.equal(readFileSync(join(leftoversDirectory, "review", "probes", "edge.test.js"), "utf8"), "probe\n");
  assert.equal(existsSync(join(leftoversDirectory, "review", "staged.js")), true);
  assert.match(readFileSync(join(leftoversDirectory, "review.patch"), "utf8"), /-export const add = \(a, b\) => a \+ b;/);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: specDirectory }).toString(), "");
  assert.deepEqual(setAsideStageLeftovers(repositoryDirectory, specDirectory, "review", entriesBeforeStage), []);
});
