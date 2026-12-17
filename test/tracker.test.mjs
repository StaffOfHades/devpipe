import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectTracker, publishMergeRequestTicketNote } from "../dist/tracker.js";
import { installFakeForgeClis } from "./helpers/fakeForgeCli.mjs";

function repositoryWith(devpipeConfig, remoteUrl) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-tracker-test-"));
  execFileSync("git", ["init", "--quiet"], { cwd: repositoryDirectory, stdio: "pipe" });
  if (remoteUrl !== undefined) execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: repositoryDirectory, stdio: "pipe" });
  if (devpipeConfig !== undefined) writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify(devpipeConfig));
  return repositoryDirectory;
}

function withFakeClis(testContext, responsesByCliName) {
  const fakeClis = installFakeForgeClis(responsesByCliName);
  testContext.after(() => fakeClis.restore());
  return fakeClis;
}

function capturedConsoleLines(testContext) {
  const capturedLines = [];
  testContext.mock.method(console, "log", (...parts) => capturedLines.push(parts.join(" ")));
  return capturedLines;
}

const trackerContractMethodNames = ["fetchTicket", "createTicket", "commentOnTicket", "transitionTicket", "linkTickets"];

test("every tracker implements the whole contract; the config picks it, the forge is the default", () => {
  const trackerByType = {
    github: projectTracker(repositoryWith(undefined, "git@github.com:o/p.git")),
    gitlab: projectTracker(repositoryWith({ tracker: "gitlab" }, "git@github.com:o/p.git")),
    bitbucket: projectTracker(repositoryWith({ forge: "bitbucket" })),
    jira: projectTracker(repositoryWith({ tracker: { type: "jira", projectKey: "PLAT" } }, "git@github.com:o/p.git")),
  };
  for (const [trackerType, tracker] of Object.entries(trackerByType)) {
    assert.equal(tracker.trackerType, trackerType);
    for (const methodName of trackerContractMethodNames) assert.equal(typeof tracker[methodName], "function", `${trackerType}.${methodName}`);
  }
  assert.throws(() => projectTracker(repositoryWith(undefined)), /cannot detect tracker/);
});

test("a forge's issues as tracker: tickets are written through the forge, transitions and links are declined", (testContext) => {
  const fakeClis = withFakeClis(testContext, { gh: { "issue create": "https://github.com/o/p/issues/13\n", "issue comment": "" } });
  const capturedLines = capturedConsoleLines(testContext);
  const tracker = projectTracker(repositoryWith({ tracker: "github" }));
  assert.deepEqual(tracker.createTicket("New", "Body"), { trackerType: "github", ticketReference: "#13", url: "https://github.com/o/p/issues/13", title: "New", body: "Body" });
  tracker.commentOnTicket("#13", "note");
  assert.equal(tracker.transitionTicket("#13", "In Review"), false);
  tracker.linkTickets("#13", "#12");
  assert.deepEqual(capturedLines, ['ticket: github has no workflow transitions — skipping "In Review"']);
  assert.deepEqual(fakeClis.calls().map((call) => call.cliArguments.join(" ")), ["issue create --title New --body Body", "issue comment 13 --body note"]);
});

test("jira: create needs a project key, and the merge-request note comments then transitions by name", (testContext) => {
  for (const [name, value] of Object.entries({ JIRA_BASE_URL: "https://jira.example.com/", JIRA_EMAIL: "a@example.com", JIRA_API_TOKEN: "token" })) {
    const savedValue = process.env[name];
    process.env[name] = value;
    testContext.after(() => (savedValue === undefined ? delete process.env[name] : (process.env[name] = savedValue)));
  }
  const fakeClis = withFakeClis(testContext, {
    curl: {
      "/rest/api/2/issue": { key: "PLAT-9" },
      "/rest/api/2/issue/PLAT-9/comment": {},
      "/rest/api/2/issue/PLAT-9/transitions": { transitions: [{ id: "31", name: "In Review" }] },
      "/rest/api/2/issueLink": {},
    },
  });
  const capturedLines = capturedConsoleLines(testContext);
  assert.throws(() => projectTracker(repositoryWith({ tracker: "jira" })).createTicket("New", "Body"), /requires a projectKey/);

  const repositoryDirectory = repositoryWith({ tracker: { type: "jira", projectKey: "PLAT", transitions: { onMergeRequestOpened: "in review" } } });
  const tracker = projectTracker(repositoryDirectory);
  assert.deepEqual(tracker.createTicket("New", "Body"), { trackerType: "jira", ticketReference: "PLAT-9", url: "https://jira.example.com/browse/PLAT-9", title: "New", body: "Body" });
  tracker.linkTickets("PLAT-9", "PLAT-1");
  assert.equal(tracker.transitionTicket("PLAT-9", "Done"), false);

  publishMergeRequestTicketNote(repositoryDirectory, "PLAT-9", mkdtempSync(join(tmpdir(), "devpipe-tracker-spec-")), "devpipe/0001-x");
  assert.deepEqual(capturedLines, [
    'ticket: no transition named "Done" available on PLAT-9 — skipping',
    "ticket: note posted to PLAT-9",
    'ticket: PLAT-9 transitioned to "in review"',
  ]);
  const postedBodies = fakeClis
    .calls()
    .filter((call) => call.cliArguments.includes("POST") && call.cliArguments.includes("-d"))
    .map((call) => [call.cliArguments.at(-1).replace("https://jira.example.com", ""), JSON.parse(call.cliArguments[call.cliArguments.indexOf("-d") + 1])]);
  assert.deepEqual(postedBodies, [
    ["/rest/api/2/issue", { fields: { project: { key: "PLAT" }, summary: "New", description: "Body", issuetype: { name: "Task" } } }],
    ["/rest/api/2/issueLink", { type: { name: "Relates" }, inwardIssue: { key: "PLAT-9" }, outwardIssue: { key: "PLAT-1" } }],
    ["/rest/api/2/issue/PLAT-9/comment", { body: "A merge request has been opened for this ticket.\n\nBranch: devpipe/0001-x" }],
    ["/rest/api/2/issue/PLAT-9/transitions", { transition: { id: "31" } }],
  ]);
});
