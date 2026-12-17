import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectForge, forgeNamed, projectForgeName, recordProjectForge, recordedForgeName, requireProjectForge } from "../dist/forge.js";
import { fetchMergeRequestStatus } from "../dist/cleanup.js";

function gitIn(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function repositoryWithRemote(remoteUrl) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-forge-test-"));
  gitIn(repositoryDirectory, "init", "--quiet");
  if (remoteUrl !== undefined) gitIn(repositoryDirectory, "remote", "add", "origin", remoteUrl);
  return repositoryDirectory;
}

// A spy in the command runner's place. A call is answered by the first response whose key opens
// or closes its space-joined arguments; one with no response throws, as a CLI's non-zero exit does.
function commandRunnerSpy(responses) {
  return mock.fn((command, commandArguments) => {
    const joinedArguments = commandArguments.join(" ");
    const responseKey = Object.keys(responses).find((key) => joinedArguments.startsWith(key) || joinedArguments.endsWith(key));
    if (responseKey === undefined) throw new Error(`${command} ${joinedArguments}: exit 1`);
    const response = responses[responseKey];
    return typeof response === "string" ? response.trim() : JSON.stringify(response);
  });
}

const spiedCalls = (runCommand) =>
  runCommand.mock.calls.map(({ arguments: [command, commandArguments, options] }) => ({ command, commandArguments, standardInput: options?.standardInput ?? "" }));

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
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "github", previousForgeName: undefined });
  gitIn(repositoryDirectory, "remote", "set-url", "origin", "https://gitlab.example.com/owner/project.git");
  assert.equal(projectForgeName(repositoryDirectory), "github");
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "gitlab", previousForgeName: "github" });
  assert.equal(projectForgeName(repositoryDirectory), "gitlab");
  assert.equal(recordedForgeName(repositoryDirectory), "gitlab");

  gitIn(repositoryDirectory, "remote", "remove", "origin");
  assert.equal(detectForge(repositoryDirectory), undefined);
  assert.deepEqual(recordProjectForge(repositoryDirectory), { forgeName: "gitlab", previousForgeName: "gitlab" });

  const remotelessRepository = repositoryWithRemote(undefined);
  assert.deepEqual(recordProjectForge(remotelessRepository), { forgeName: undefined, previousForgeName: undefined });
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

test("github: issues, merge requests and reviews map to the contract's shapes", () => {
  const runCommand = commandRunnerSpy({
    "issue view 12": { number: 12, title: "Add average", body: null, url: "https://github.com/o/p/issues/12" },
    "issue create": "https://github.com/o/p/issues/13\n",
    "issue comment": "",
    "pr view 7 --json state": { state: "MERGED", mergedAt: "2026-12-01T10:00:00Z" },
    "pr view 7": { number: 7, url: "https://github.com/o/p/pull/7", title: "T", body: "B", author: { login: "ana" }, baseRefName: "main", headRefName: "f", headRefOid: "abc" },
    "pr view devpipe/0001-existing": { url: "https://github.com/o/p/pull/7" },
    "pr edit": "",
    "pr create": "https://github.com/o/p/pull/8\n",
    "pr review": "",
    "pr comment": "",
  });
  const forge = forgeNamed("github", "/checkout", runCommand);
  assert.deepEqual(forge.fetchIssue("12"), { forgeName: "github", issueReference: "#12", url: "https://github.com/o/p/issues/12", title: "Add average", body: "" });
  assert.deepEqual(forge.createIssue("New", "Body"), { forgeName: "github", issueReference: "#13", url: "https://github.com/o/p/issues/13", title: "New", body: "Body" });
  forge.commentOnIssue("#12", "note");
  const mergeRequest = forge.fetchMergeRequest("7");
  assert.deepEqual(mergeRequest, {
    forgeName: "github",
    mergeRequestNumber: "7",
    url: "https://github.com/o/p/pull/7",
    title: "T",
    body: "B",
    authorLogin: "ana",
    baseRefName: "main",
    headRefName: "f",
    headSha: "abc",
  });
  assert.equal(forge.mergeRequestHeadFetchRef(mergeRequest), "pull/7/head");
  assert.deepEqual(forge.fetchMergeRequestStatus("7"), { state: "merged", mergedAt: "2026-12-01T10:00:00Z" });
  assert.equal(forge.findMergeRequestUrl("devpipe/0002-new"), undefined);
  assert.equal(forge.openOrUpdateMergeRequest("devpipe/0002-new", { title: "New MR", body: "created body" }), "https://github.com/o/p/pull/8");
  assert.equal(forge.openOrUpdateMergeRequest("devpipe/0001-existing", { title: "Old MR", body: "updated body" }), "https://github.com/o/p/pull/7");
  assert.equal(forge.postMergeRequestReview("7", "plain review"), true);
  assert.equal(forge.postMergeRequestReview("7", "formal review", "request-changes"), true);

  const calls = spiedCalls(runCommand);
  assert.ok(calls.every((call) => call.command === "gh"));
  assert.ok(runCommand.mock.calls.every((call) => call.arguments[2].workingDirectory === "/checkout"));
  const writeCalls = calls.filter((call) => !/ view /.test(` ${call.commandArguments.join(" ")} `));
  assert.deepEqual(
    writeCalls.map((call) => [call.commandArguments.join(" "), call.standardInput]),
    [
      ["issue create --title New --body Body", ""],
      ["issue comment 12 --body note", ""],
      ["pr create --head devpipe/0002-new --title New MR --body-file -", "created body"],
      ["pr edit devpipe/0001-existing --title Old MR --body-file -", "updated body"],
      ["pr comment 7 --body-file -", "plain review"],
      ["pr review 7 --request-changes --body-file -", "formal review"],
    ],
  );
});

test("gitlab: a request-changes verdict is posted as a note and reported as not applied", () => {
  const runCommand = commandRunnerSpy({
    "issue create": "Creating issue in o/p\nhttps://gitlab.com/o/p/-/issues/5\n",
    "mr view 4": { iid: 4, web_url: "https://gitlab.com/o/p/-/merge_requests/4", title: "T", description: null, author: { username: "ana" }, target_branch: "main", source_branch: "f", sha: "abc", state: "opened" },
    "mr note": "",
    "mr approve": "",
    "mr create": "Creating merge request\nhttps://gitlab.com/o/p/-/merge_requests/9\n",
  });
  const forge = forgeNamed("gitlab", "/checkout", runCommand);
  assert.equal(forge.createIssue("New", "Body").issueReference, "#5");
  const mergeRequest = forge.fetchMergeRequest("4");
  assert.equal(mergeRequest.body, "");
  assert.equal(mergeRequest.headSha, "abc");
  assert.equal(forge.mergeRequestHeadFetchRef(mergeRequest), "refs/merge-requests/4/head");
  assert.deepEqual(forge.fetchMergeRequestStatus("4"), { state: "open", mergedAt: undefined });
  assert.equal(forge.openOrUpdateMergeRequest("devpipe/0002-new", { title: "New MR", body: "b" }), "https://gitlab.com/o/p/-/merge_requests/9");
  assert.equal(forge.postMergeRequestReview("4", "review", "request-changes"), false);
  assert.equal(forge.postMergeRequestReview("4", "review", "approve"), true);
  const reviewCalls = spiedCalls(runCommand).map((call) => call.commandArguments.join(" ")).filter((joined) => /^mr (note|approve)/.test(joined));
  assert.deepEqual(reviewCalls, ["mr note 4 --message review", "mr note 4 --message review", "mr approve 4"]);
});

test("bitbucket: the repository comes from the origin remote and bodies travel through stdin", () => {
  const runCommand = commandRunnerSpy({
    "/pullrequests/3": { id: 3, state: "DECLINED", title: "T", links: { html: { href: "https://bitbucket.org/team/project/pull-requests/3" } }, source: { branch: { name: "f" }, commit: { hash: "abc" } }, destination: { branch: { name: "main" } } },
    "/pullrequests/3/comments": {},
    "/pullrequests/3/approve": {},
    "/pullrequests": { links: { html: { href: "https://bitbucket.org/team/project/pull-requests/4" } } },
  });
  const repositoryDirectory = repositoryWithRemote("git@bitbucket.org:team/project.git");
  assert.equal(requireProjectForge(repositoryDirectory).forgeName, "bitbucket");
  const forge = forgeNamed("bitbucket", repositoryDirectory, runCommand);
  assert.deepEqual(forge.fetchMergeRequestStatus("3"), { state: "closed", mergedAt: undefined });
  const mergeRequest = forge.fetchMergeRequest("3");
  assert.equal(forge.mergeRequestHeadFetchRef(mergeRequest), "f");
  assert.equal(forge.openOrUpdateMergeRequest("f", { title: "New", body: "b" }), "https://bitbucket.org/team/project/pull-requests/4");
  assert.equal(forge.postMergeRequestReview("3", "review body", "approve"), true);

  const calls = spiedCalls(runCommand);
  const apiRoot = "https://api.bitbucket.org/2.0/repositories/team/project";
  assert.ok(calls.every((call) => call.commandArguments.at(-1).startsWith(`${apiRoot}/`)));
  const callTo = (resourcePath) => calls.findLast((call) => call.commandArguments.at(-1) === `${apiRoot}/${resourcePath}`);
  assert.deepEqual(JSON.parse(callTo("pullrequests").standardInput), { title: "New", description: "b", source: { branch: { name: "f" } } });
  assert.deepEqual(JSON.parse(callTo("pullrequests/3/comments").standardInput), { content: { raw: "review body" } });
  assert.equal(callTo("pullrequests/3/approve").standardInput, "");
  assert.throws(() => forgeNamed("bitbucket", repositoryWithRemote("git@github.com:o/p.git")).fetchIssue("1"), /cannot parse Bitbucket repository/);
});
