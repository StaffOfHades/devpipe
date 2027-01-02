import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { projectTracker } from "../../dist/tracker/tracker.js";

function repositoryWith(devpipeConfig, remoteUrl) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-tracker-test-"));
  execFileSync("git", ["init", "--quiet"], { cwd: repositoryDirectory, stdio: "pipe" });
  if (remoteUrl !== undefined) execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: repositoryDirectory, stdio: "pipe" });
  if (devpipeConfig !== undefined) writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify(devpipeConfig));
  return repositoryDirectory;
}

test("the config picks the tracker, the forge is the default", () => {
  const trackerByType = {
    github: projectTracker(repositoryWith(undefined, "git@github.com:o/p.git")),
    gitlab: projectTracker(repositoryWith({ tracker: "gitlab" }, "git@github.com:o/p.git")),
    bitbucket: projectTracker(repositoryWith({ forge: "bitbucket" })),
    jira: projectTracker(repositoryWith({ tracker: { type: "jira", projectKey: "PLAT" } }, "git@github.com:o/p.git")),
  };
  for (const [trackerType, tracker] of Object.entries(trackerByType)) assert.equal(tracker.trackerType, trackerType);
  assert.throws(() => projectTracker(repositoryWith(undefined)), /cannot detect tracker/);
  assert.throws(() => projectTracker(repositoryWith({ tracker: "jira" })).createTicket("New", "Body"), /requires a projectKey/);
});
