import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMergeRequestDocument, pushRunBranch } from "../../dist/pipeline/publish.js";

function git(repositoryDirectory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" }).toString().trim();
}

function repositoryWithCommit() {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-publish-test-"));
  git(repositoryDirectory, "init", "-q", "-b", "devpipe/0002-add-thing");
  git(repositoryDirectory, "config", "user.name", "devpipe-test");
  git(repositoryDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(repositoryDirectory, "thing.js"), "export const thing = 1;\n");
  git(repositoryDirectory, "add", "-A");
  git(repositoryDirectory, "commit", "-q", "-m", "add thing");
  return repositoryDirectory;
}

function bareRemoteFor(repositoryDirectory) {
  const remoteDirectory = mkdtempSync(join(tmpdir(), "devpipe-publish-remote-"));
  git(remoteDirectory, "init", "-q", "--bare");
  git(repositoryDirectory, "remote", "add", "origin", remoteDirectory);
  return remoteDirectory;
}

test("merge-request.md: the first '# ' line is the title, the rest the body", () => {
  assert.deepEqual(parseMergeRequestDocument("# Add thing\n\n## Summary\nAdds it.\n"), {
    title: "Add thing",
    body: "## Summary\nAdds it.",
  });
  assert.deepEqual(parseMergeRequestDocument("Add thing\nbody"), { title: "Add thing", body: "Add thing\nbody" });
});

test("pushRunBranch pushes HEAD to the run branch on origin", () => {
  const repositoryDirectory = repositoryWithCommit();
  const remoteDirectory = bareRemoteFor(repositoryDirectory);
  assert.deepEqual(pushRunBranch(repositoryDirectory, "devpipe/0002-add-thing"), { pushed: true });
  assert.equal(git(remoteDirectory, "rev-parse", "devpipe/0002-add-thing"), git(repositoryDirectory, "rev-parse", "HEAD"));
});

test("pushRunBranch never forces: remote-side commits produce a pull-and-resume skip", () => {
  const repositoryDirectory = repositoryWithCommit();
  const remoteDirectory = bareRemoteFor(repositoryDirectory);
  pushRunBranch(repositoryDirectory, "devpipe/0002-add-thing");
  const reviewerClone = mkdtempSync(join(tmpdir(), "devpipe-publish-reviewer-"));
  execFileSync("git", ["clone", "-q", "-b", "devpipe/0002-add-thing", remoteDirectory, reviewerClone]);
  writeFileSync(join(reviewerClone, "thing.js"), "export const thing = 2;\n");
  git(reviewerClone, "-c", "user.name=r", "-c", "user.email=r@r", "commit", "-qam", "reviewer fix");
  git(reviewerClone, "push", "-q", "origin", "devpipe/0002-add-thing");
  const reviewerTip = git(remoteDirectory, "rev-parse", "devpipe/0002-add-thing");

  writeFileSync(join(repositoryDirectory, "other.js"), "x\n");
  git(repositoryDirectory, "add", "-A");
  git(repositoryDirectory, "commit", "-q", "-m", "local change");
  const pushOutcome = pushRunBranch(repositoryDirectory, "devpipe/0002-add-thing");
  assert.equal(pushOutcome.pushed, false);
  assert.match(pushOutcome.skipReason, /has commits the local branch lacks — pull them/);
  assert.equal(git(remoteDirectory, "rev-parse", "devpipe/0002-add-thing"), reviewerTip);
});

test("pushRunBranch skips without an origin remote", () => {
  assert.deepEqual(pushRunBranch(repositoryWithCommit(), "devpipe/0002-add-thing"), {
    pushed: false,
    skipReason: "no origin remote",
  });
});
