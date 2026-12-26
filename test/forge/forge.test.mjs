import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectForge,
  forgeNamed,
  parseMergeRequestNumber,
  projectForgeName,
  recordProjectForge,
  recordedForgeName,
  requireProjectForge,
} from "../../dist/forge/forge.js";
import { fetchMergeRequestStatus } from "../../dist/commands/cleanup.js";

function gitIn(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function repositoryWithRemote(remoteUrl) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-forge-test-"));
  gitIn(repositoryDirectory, "init", "--quiet");
  if (remoteUrl !== undefined) gitIn(repositoryDirectory, "remote", "add", "origin", remoteUrl);
  return repositoryDirectory;
}

const forgeContractMethodNames = [
  "fetchIssue",
  "createIssue",
  "commentOnIssue",
  "fetchMergeRequest",
  "fetchMergeRequestStatus",
  "findMergeRequestUrl",
  "openOrUpdateMergeRequest",
  "mergeRequestHeadFetchRef",
  "postMergeRequestReview",
];

test("every forge implements the whole contract under its own name", () => {
  for (const forgeName of ["github", "gitlab", "bitbucket"]) {
    const forge = forgeNamed(forgeName, "/nowhere");
    assert.equal(forge.forgeName, forgeName);
    for (const methodName of forgeContractMethodNames) assert.equal(typeof forge[methodName], "function", `${forgeName}.${methodName}`);
  }
});

test("the forge is detected once, recorded in the repository's git config, and read from there afterwards", () => {
  const repositoryDirectory = repositoryWithRemote("git@github.com:owner/project.git");
  assert.equal(recordedForgeName(repositoryDirectory), undefined);
  assert.equal(projectForgeName(repositoryDirectory), "github");
  assert.equal(gitIn(repositoryDirectory, "config", "--get", "devpipe.forge"), "github");

  // The record answers where the remote would say otherwise: nothing is detected again.
  const recordedRepository = repositoryWithRemote("git@github.com:owner/project.git");
  gitIn(recordedRepository, "config", "--local", "devpipe.forge", "gitlab");
  assert.equal(projectForgeName(recordedRepository), "gitlab");
  assert.equal(requireProjectForge(recordedRepository).forgeName, "gitlab");

  // The owner's explicit config key outranks the record.
  const configuredRepository = repositoryWithRemote("git@github.com:owner/project.git");
  gitIn(configuredRepository, "config", "--local", "devpipe.forge", "gitlab");
  writeFileSync(join(configuredRepository, ".devpipe.json"), JSON.stringify({ forge: "bitbucket" }));
  assert.equal(projectForgeName(configuredRepository), "bitbucket");
});

test("run initialization detects again: a moved repository gets a new record, an undetectable one keeps its record", () => {
  const repositoryDirectory = repositoryWithRemote("https://github.com/owner/project.git");
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "github", previousForgeName: undefined, recordKeptForUnrecognizedOrigin: false });
  gitIn(repositoryDirectory, "remote", "set-url", "origin", "https://gitlab.example.com/owner/project.git");
  assert.equal(projectForgeName(repositoryDirectory), "github");
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "gitlab", previousForgeName: "github", recordKeptForUnrecognizedOrigin: false });
  assert.equal(projectForgeName(repositoryDirectory), "gitlab");
  assert.equal(recordedForgeName(repositoryDirectory), "gitlab");

  gitIn(repositoryDirectory, "remote", "remove", "origin");
  assert.equal(detectForge(repositoryDirectory), undefined);
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "gitlab", previousForgeName: "gitlab", recordKeptForUnrecognizedOrigin: false });

  // An origin whose host names no forge keeps the record too, and says the record answered alone.
  gitIn(repositoryDirectory, "remote", "add", "origin", "https://git.company.example/owner/project.git");
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "gitlab", previousForgeName: "gitlab", recordKeptForUnrecognizedOrigin: true });
  writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify({ forge: "gitlab" }));
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "gitlab", previousForgeName: "gitlab", recordKeptForUnrecognizedOrigin: false });

  const remotelessRepository = repositoryWithRemote(undefined);
  assert.deepEqual(recordProjectForge(remotelessRepository), { forgeName: undefined, previousForgeName: undefined, recordKeptForUnrecognizedOrigin: false });
  assert.equal(projectForgeName(remotelessRepository), undefined);
  assert.throws(() => requireProjectForge(remotelessRepository), /cannot detect forge/);
  assert.deepEqual(fetchMergeRequestStatus(remotelessRepository, "https://example.com/pull/3"), { url: "https://example.com/pull/3", state: "unknown" });
});

test("a worktree reads the record its repository holds", () => {
  const repositoryDirectory = repositoryWithRemote(undefined);
  gitIn(repositoryDirectory, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "baseline");
  gitIn(repositoryDirectory, "config", "--local", "devpipe.forge", "gitlab");
  const worktreePath = join(mkdtempSync(join(tmpdir(), "devpipe-forge-worktree-")), "run");
  gitIn(repositoryDirectory, "worktree", "add", "--quiet", "-b", "devpipe/0001-x", worktreePath);
  assert.equal(projectForgeName(worktreePath), "gitlab");
});

test("parses MR numbers from all three forge URL shapes", () => {
  assert.equal(parseMergeRequestNumber("https://github.com/owner/repo/pull/6"), "6");
  assert.equal(parseMergeRequestNumber("https://gitlab.com/owner/repo/-/merge_requests/12"), "12");
  assert.equal(parseMergeRequestNumber("https://bitbucket.org/owner/repo/pull-requests/3"), "3");
});

test("parses bare and hash-prefixed numbers", () => {
  assert.equal(parseMergeRequestNumber("7"), "7");
  assert.equal(parseMergeRequestNumber("#7"), "7");
  assert.equal(parseMergeRequestNumber("  #7  "), "7");
});

test("rejects references with no number", () => {
  assert.throws(() => parseMergeRequestNumber("main"), /cannot parse/);
  assert.throws(() => parseMergeRequestNumber(""), /cannot parse/);
});

test("forge and tracker commands run with colour off, whatever the shell forces: gh and glab colour piped JSON under CLICOLOR_FORCE or GH_FORCE_TTY", async () => {
  const { plainOutputEnvironment, runForgeCommand } = await import("../../dist/forge/forgeCommand.js");
  const { runTrackerRead } = await import("../../dist/tracker/ticketContext.js");
  const forcedColour = { CLICOLOR_FORCE: "1", GH_FORCE_TTY: "100", FORCE_COLOR: "1" };

  assert.deepEqual(plainOutputEnvironment({ PATH: "/usr/bin", GH_TOKEN: "kept", ...forcedColour }), { PATH: "/usr/bin", GH_TOKEN: "kept", NO_COLOR: "1" });

  const inheritedValues = Object.fromEntries(Object.keys(forcedColour).map((name) => [name, process.env[name]]));
  Object.assign(process.env, forcedColour);
  try {
    const printColourVariables = ["-c", 'echo "[$CLICOLOR_FORCE][$GH_FORCE_TTY][$FORCE_COLOR][$NO_COLOR]"'];
    assert.equal(runForgeCommand("sh", printColourVariables), "[][][][1]");
    assert.equal(runTrackerRead("sh", printColourVariables).trim(), "[][][][1]");
  } finally {
    for (const [name, inheritedValue] of Object.entries(inheritedValues)) {
      if (inheritedValue === undefined) delete process.env[name];
      else process.env[name] = inheritedValue;
    }
  }
});
