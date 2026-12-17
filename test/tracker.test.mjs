import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectTracker } from "../dist/tracker.js";
import { ForgeIssueTracker } from "../dist/trackers/forgeIssueTracker.js";
import { JiraTracker } from "../dist/trackers/jira.js";

function repositoryWith(devpipeConfig, remoteUrl) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-tracker-test-"));
  execFileSync("git", ["init", "--quiet"], { cwd: repositoryDirectory, stdio: "pipe" });
  if (remoteUrl !== undefined) execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: repositoryDirectory, stdio: "pipe" });
  if (devpipeConfig !== undefined) writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify(devpipeConfig));
  return repositoryDirectory;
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

test("a forge's issues as tracker: tickets go through the Forge contract, transitions and links are declined", (testContext) => {
  const forgeIssue = { forgeName: "github", issueReference: "#13", url: "https://github.com/o/p/issues/13", title: "New", body: "Body" };
  const forge = { forgeName: "github", fetchIssue: mock.fn(() => forgeIssue), createIssue: mock.fn(() => forgeIssue), commentOnIssue: mock.fn() };
  const capturedLines = capturedConsoleLines(testContext);
  const tracker = new ForgeIssueTracker(forge);
  const expectedTicket = { trackerType: "github", ticketReference: "#13", url: "https://github.com/o/p/issues/13", title: "New", body: "Body" };
  assert.equal(tracker.trackerType, "github");
  assert.deepEqual(tracker.fetchTicket("13"), expectedTicket);
  assert.deepEqual(tracker.createTicket("New", "Body"), expectedTicket);
  tracker.commentOnTicket("#13", "note");
  assert.equal(tracker.transitionTicket("#13", "In Review"), false);
  tracker.linkTickets("#13", "#12");
  assert.deepEqual(forge.fetchIssue.mock.calls[0].arguments, ["13"]);
  assert.deepEqual(forge.createIssue.mock.calls[0].arguments, ["New", "Body"]);
  assert.deepEqual(forge.commentOnIssue.mock.calls.map((call) => call.arguments), [["#13", "note"]]);
  assert.deepEqual(capturedLines, ['ticket: github has no workflow transitions — skipping "In Review"']);
});

test("jira: create needs a project key; writes post the documented bodies and a transition is matched by name", (testContext) => {
  for (const [name, value] of Object.entries({ JIRA_BASE_URL: "https://jira.example.com/", JIRA_EMAIL: "a@example.com", JIRA_API_TOKEN: "token" })) {
    const savedValue = process.env[name];
    process.env[name] = value;
    testContext.after(() => (savedValue === undefined ? delete process.env[name] : (process.env[name] = savedValue)));
  }
  const responseByApiPath = {
    "/rest/api/2/issue": { key: "PLAT-9" },
    "/rest/api/2/issue/PLAT-9/transitions": { transitions: [{ id: "31", name: "In Review" }] },
  };
  const runCommand = mock.fn((_command, commandArguments) =>
    JSON.stringify(responseByApiPath[commandArguments.at(-1).replace("https://jira.example.com", "")] ?? {}),
  );
  const capturedLines = capturedConsoleLines(testContext);
  assert.throws(() => new JiraTracker({ trackerType: "jira" }, runCommand).createTicket("New", "Body"), /requires a projectKey/);
  assert.equal(runCommand.mock.callCount(), 0);

  const tracker = new JiraTracker({ trackerType: "jira", projectKey: "PLAT" }, runCommand);
  assert.deepEqual(tracker.createTicket("New", "Body"), { trackerType: "jira", ticketReference: "PLAT-9", url: "https://jira.example.com/browse/PLAT-9", title: "New", body: "Body" });
  tracker.linkTickets("PLAT-9", "PLAT-1");
  tracker.commentOnTicket("PLAT-9", "note");
  assert.equal(tracker.transitionTicket("PLAT-9", "Done"), false);
  assert.equal(tracker.transitionTicket("PLAT-9", "in review"), true);
  assert.deepEqual(capturedLines, ['ticket: no transition named "Done" available on PLAT-9 — skipping']);

  const calls = runCommand.mock.calls.map((call) => call.arguments);
  assert.ok(calls.every(([command, commandArguments]) => command === "curl" && commandArguments.includes("a@example.com:token")));
  const postedBodies = calls
    .filter(([, commandArguments]) => commandArguments.includes("POST"))
    .map(([, commandArguments]) => [commandArguments.at(-1).replace("https://jira.example.com", ""), JSON.parse(commandArguments[commandArguments.indexOf("-d") + 1])]);
  assert.deepEqual(postedBodies, [
    ["/rest/api/2/issue", { fields: { project: { key: "PLAT" }, summary: "New", description: "Body", issuetype: { name: "Task" } } }],
    ["/rest/api/2/issueLink", { type: { name: "Relates" }, inwardIssue: { key: "PLAT-9" }, outwardIssue: { key: "PLAT-1" } }],
    ["/rest/api/2/issue/PLAT-9/comment", { body: "note" }],
    ["/rest/api/2/issue/PLAT-9/transitions", { transition: { id: "31" } }],
  ]);
});
