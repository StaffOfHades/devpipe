import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBashSpecCheckpointHook, createGitCheckpointHook } from "../dist/hooks.js";
import {
  collectHumanSpecEdits,
  ensureSpecRepository,
  humanEditNotice,
  migrateWorktreeSpecDirectory,
  specDirectoryPath,
  writeSpecFile,
} from "../dist/specRepository.js";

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

test("a pre-0017 spec folder moves out of the worktree branch in one commit, keeping its contents", () => {
  const worktreeDirectory = mkdtempSync(join(tmpdir(), "devpipe-legacy-worktree-"));
  git(worktreeDirectory, "init", "-q", "-b", "devpipe/0002-add-thing");
  git(worktreeDirectory, "config", "user.name", "devpipe-test");
  git(worktreeDirectory, "config", "user.email", "devpipe-test@example.com");
  mkdirSync(join(worktreeDirectory, "specs", specDirectoryName), { recursive: true });
  writeFileSync(join(worktreeDirectory, "specs", specDirectoryName, "requirements.md"), "reqs\n");
  writeFileSync(join(worktreeDirectory, "thing.js"), "thing\n");
  git(worktreeDirectory, "add", "-A");
  git(worktreeDirectory, "commit", "-q", "-m", "agent(implement): checkpoint thing.js");
  const checkoutSpecDirectory = join(mkdtempSync(join(tmpdir(), "devpipe-legacy-checkout-")), "specs", specDirectoryName);

  assert.equal(migrateWorktreeSpecDirectory(worktreeDirectory, checkoutSpecDirectory), true);
  assert.equal(readFileSync(join(checkoutSpecDirectory, "requirements.md"), "utf8"), "reqs\n");
  assert.equal(existsSync(join(worktreeDirectory, "specs", specDirectoryName)), false);
  assert.equal(git(worktreeDirectory, "log", "-1", "--format=%s"), "devpipe: move working specs out of the branch (specs/0017)");
  assert.deepEqual(git(worktreeDirectory, "ls-files").split("\n"), ["thing.js"]);
  assert.equal(git(worktreeDirectory, "rev-list", "--count", "HEAD"), "2");
  assert.equal(migrateWorktreeSpecDirectory(worktreeDirectory, checkoutSpecDirectory), false);
});
