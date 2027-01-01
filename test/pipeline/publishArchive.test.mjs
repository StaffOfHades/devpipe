import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  archivedRunNumbers,
  archiveRootForRepository,
  ensureRunWorktree,
  existingRunBranchNumbers,
  runBranchName,
} from "../../dist/platform/worktree.js";
import { ensureSpecRepository, specDirectoryPath, writeSpecFile } from "../../dist/specification/specRepository.js";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const publishStepModulePath = "../../dist/pipeline/publishStep.js";

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function configureIdentity(directory) {
  git(directory, "config", "user.name", "devpipe-test");
  git(directory, "config", "user.email", "devpipe-test@example.com");
}

function checkout({ withOrigin }) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-publish-archive-test-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  configureIdentity(checkoutDirectory);
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  if (withOrigin) {
    const remoteDirectory = mkdtempSync(join(tmpdir(), "devpipe-publish-archive-remote-"));
    git(remoteDirectory, "init", "-q", "--bare");
    git(checkoutDirectory, "remote", "add", "origin", remoteDirectory);
  }
  return checkoutDirectory;
}

// A run at the merge-request node: worktree with one code commit, a spec repo holding what the
// stages wrote, ticket-note.md included (the merge-request stage writes it before publish).
// No merge-request.md, so a successful push records MR-SKIPPED and no forge CLI is called.
function runAtMergeRequest(checkoutDirectory, specDirectoryName) {
  const { worktreePath } = ensureRunWorktree(checkoutDirectory, specDirectoryName);
  configureIdentity(worktreePath);
  writeFileSync(join(worktreePath, "feature.js"), "feature\n");
  git(worktreePath, "add", "-A");
  git(worktreePath, "commit", "-q", "-m", "agent(implement): checkpoint feature.js");
  const specDirectory = specDirectoryPath(worktreePath, specDirectoryName);
  ensureSpecRepository(checkoutDirectory, specDirectory);
  configureIdentity(specDirectory);
  writeSpecFile(specDirectory, "requirements.md", "# Reqs\n\nDECIDED: thing — because\n");
  writeSpecFile(specDirectory, "ticket-note.md", "# Ticket note\n\nShipped the thing.\n");
  const archivePath = join(archiveRootForRepository(checkoutDirectory), specDirectoryName);
  return { worktreePath, specDirectory, archivePath };
}

function captureConsole(testContext) {
  const printedLines = [];
  for (const methodName of ["log", "warn", "error"]) {
    testContext.mock.method(console, methodName, (...printedArguments) => {
      printedLines.push(printedArguments.join(" "));
    });
  }
  return printedLines;
}

function sortedEntries(directory) {
  return readdirSync(directory).sort();
}

test("publish after a successful push archives the spec folder with its history, human edits and ticket note, without cleanup.md", async (testContext) => {
  const { publishAfterMergeRequest, formatEndOfRunMessage } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: true });
  const specDirectoryName = "0003-add-thing";
  const { worktreePath, specDirectory, archivePath } = runAtMergeRequest(checkoutDirectory, specDirectoryName);
  writeFileSync(join(specDirectory, "requirements.md"), "# Reqs\n\nDECIDED: thing — because\nhuman note\n");
  const printedLines = captureConsole(testContext);

  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);

  assert.match(
    readFileSync(join(archivePath, "publish.md"), "utf8"),
    new RegExp(`^PUSHED: ${runBranchName(specDirectoryName)} to origin$`, "m"),
  );
  assert.ok(existsSync(join(archivePath, ".git")));
  assert.ok(existsSync(join(archivePath, "ticket-note.md")));
  assert.match(readFileSync(join(archivePath, "requirements.md"), "utf8"), /human note/);
  assert.ok(!existsSync(join(archivePath, "cleanup.md")));
  const archiveLog = git(archivePath, "log", "--format=%s");
  assert.match(archiveLog, /^human: edit requirements\.md$/m);
  assert.match(archiveLog, /^devpipe: write publish\.md$/m);
  assert.equal(git(archivePath, "rev-parse", "HEAD"), git(specDirectory, "rev-parse", "HEAD"));
  assert.equal(git(specDirectory, "status", "--porcelain"), "");
  assert.ok(printedLines.join("\n").includes(formatEndOfRunMessage(archivePath)));
});

test("publish with no origin (PUSH-SKIPPED) still archives the spec folder", async (testContext) => {
  const { publishAfterMergeRequest } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: false });
  const { worktreePath, specDirectory, archivePath } = runAtMergeRequest(checkoutDirectory, "0003-add-thing");
  captureConsole(testContext);

  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);

  assert.match(readFileSync(join(archivePath, "publish.md"), "utf8"), /^PUSH-SKIPPED: no origin remote$/m);
  assert.ok(existsSync(join(archivePath, "requirements.md")));
  assert.ok(existsSync(join(archivePath, "ticket-note.md")));
  assert.equal(git(archivePath, "rev-parse", "HEAD"), git(specDirectory, "rev-parse", "HEAD"));
});

test("publish on a detached HEAD still archives the spec folder", async (testContext) => {
  const { publishAfterMergeRequest } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: true });
  const { worktreePath, specDirectory, archivePath } = runAtMergeRequest(checkoutDirectory, "0003-add-thing");
  git(worktreePath, "checkout", "-q", "--detach");
  captureConsole(testContext);

  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);

  assert.match(readFileSync(join(archivePath, "publish.md"), "utf8"), /^PUSH-SKIPPED: detached HEAD/m);
  assert.equal(git(archivePath, "rev-parse", "HEAD"), git(specDirectory, "rev-parse", "HEAD"));
});

test("a republish replaces the archive: same files and history as the spec folder, a removed file gone", async (testContext) => {
  const { publishAfterMergeRequest } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: false });
  const { worktreePath, specDirectory, archivePath } = runAtMergeRequest(checkoutDirectory, "0003-add-thing");
  writeSpecFile(specDirectory, "scratch.md", "# Scratch\n\nto be removed\n");
  captureConsole(testContext);
  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);
  assert.ok(existsSync(join(archivePath, "scratch.md")));

  rmSync(join(specDirectory, "scratch.md"));
  writeSpecFile(specDirectory, "implementation-notes.md", "# Notes\n\nDECIDED: resumed — because\n");
  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);

  assert.ok(!existsSync(join(archivePath, "scratch.md")));
  assert.ok(existsSync(join(archivePath, "implementation-notes.md")));
  assert.deepEqual(sortedEntries(archivePath), sortedEntries(specDirectory));
  assert.equal(git(archivePath, "log", "--format=%H"), git(specDirectory, "log", "--format=%H"));
  assert.equal(git(archivePath, "status", "--porcelain"), "");
  assert.deepEqual(sortedEntries(archiveRootForRepository(checkoutDirectory)), ["0003-add-thing"]);
});

test("a publish-time archive leaves spec numbering unchanged: one archive entry, its number counted once", async (testContext) => {
  const { publishAfterMergeRequest } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: false });
  const { worktreePath, specDirectory, archivePath } = runAtMergeRequest(checkoutDirectory, "0003-add-thing");
  captureConsole(testContext);

  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);
  publishAfterMergeRequest(specDirectory, worktreePath, archivePath);

  assert.deepEqual(sortedEntries(archiveRootForRepository(checkoutDirectory)), ["0003-add-thing"]);
  assert.deepEqual(archivedRunNumbers(checkoutDirectory), [3]);
  assert.deepEqual(existingRunBranchNumbers(checkoutDirectory), [3]);
});

test("publish without an archive path (--no-worktree) writes no archive and prints no end-of-run message", async (testContext) => {
  const { publishAfterMergeRequest, formatEndOfRunMessage } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: false });
  const { worktreePath, specDirectory, archivePath } = runAtMergeRequest(checkoutDirectory, "0003-add-thing");
  const printedLines = captureConsole(testContext);

  publishAfterMergeRequest(specDirectory, worktreePath, undefined);

  assert.ok(existsSync(join(specDirectory, "publish.md")));
  assert.ok(!existsSync(archiveRootForRepository(checkoutDirectory)));
  assert.ok(!printedLines.join("\n").includes(formatEndOfRunMessage(archivePath)));
  assert.doesNotMatch(printedLines.join("\n"), /devpipe cleanup/);
});

test("a failed publish-time archive prints the failure with the spec folder path, still prints the keep-the-branch hint, and does not throw", async (testContext) => {
  const { publishAfterMergeRequest, formatEndOfRunMessageWithoutArchive } = await import(publishStepModulePath);
  const checkoutDirectory = checkout({ withOrigin: false });
  const { worktreePath, specDirectory } = runAtMergeRequest(checkoutDirectory, "0003-add-thing");
  const blockingFile = join(mkdtempSync(join(tmpdir(), "devpipe-archive-blocked-")), "not-a-directory");
  writeFileSync(blockingFile, "a file where the archive root should be\n");
  const unwritableArchivePath = join(blockingFile, "0003-add-thing");
  const printedLines = captureConsole(testContext);

  assert.doesNotThrow(() => publishAfterMergeRequest(specDirectory, worktreePath, unwritableArchivePath));

  assert.ok(existsSync(join(specDirectory, "publish.md")));
  const failureLine = printedLines.find((line) => /archive/i.test(line) && line.includes(specDirectory));
  assert.ok(failureLine, `no line names the archive failure and ${specDirectory}:\n${printedLines.join("\n")}`);
  assert.match(failureLine, /fail/i);
  const hintWithoutArchive = formatEndOfRunMessageWithoutArchive(specDirectory);
  assert.ok(printedLines.includes(hintWithoutArchive));
  assert.match(hintWithoutArchive, /without deleting[^.]*\bbranch/i);
  assert.match(hintWithoutArchive, /devpipe cleanup/);
  assert.ok(!hintWithoutArchive.includes(unwritableArchivePath));
  assert.doesNotMatch(hintWithoutArchive, /(^|\s)--[a-z]/);
});

test("the end-of-run message says merge without deleting the local branch, then devpipe cleanup, names the archive and no CLI flag", async () => {
  const { formatEndOfRunMessage } = await import(publishStepModulePath);
  const archivePath = "/home/someone/.devpipe/archive/repo-1234abcd/0003-add-thing";

  const endOfRunMessage = formatEndOfRunMessage(archivePath);
  const loweredMessage = endOfRunMessage.toLowerCase();

  assert.ok(endOfRunMessage.includes(archivePath));
  assert.match(endOfRunMessage, /(without deleting|keep(ing)?)[^.]*\bbranch/i);
  assert.match(endOfRunMessage, /devpipe cleanup/);
  assert.ok(loweredMessage.includes("merge"));
  assert.ok(loweredMessage.indexOf("merge") < loweredMessage.indexOf("devpipe cleanup"));
  assert.doesNotMatch(endOfRunMessage, /(^|\s)--[a-z]/);
});
