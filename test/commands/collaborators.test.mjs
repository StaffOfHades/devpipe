import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchMergeRequestStatus } from "../../dist/commands/cleanup.js";
import { publishMergeRequest } from "../../dist/pipeline/publish.js";
import { postStandaloneReview } from "../../dist/commands/review.js";
import { reviewPostBodyFileName } from "../../dist/specification/specFileNames.js";
import { publishTicketBreakdown } from "../../dist/commands/tickets.js";
import { publishMergeRequestTicketNote } from "../../dist/tracker/tracker.js";
import { ForgeIssueTracker } from "../../dist/tracker/forgeIssueTracker.js";
import { reviewsRootForRepository } from "../../dist/platform/worktree.js";
import { InMemoryForge, InMemoryTracker } from "../helpers/inMemoryContracts.mjs";

const temporaryDirectory = (prefix) => mkdtempSync(join(tmpdir(), prefix));

function gitIn(directory, ...gitArguments) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: directory, stdio: "pipe" }).toString().trim();
}

function capturedConsoleLines(testContext) {
  const capturedLines = [];
  testContext.mock.method(console, "log", (...parts) => capturedLines.push(parts.join(" ")));
  return capturedLines;
}

test("publish pushes the branch, then opens the merge request through whatever forge it is handed", () => {
  const originDirectory = temporaryDirectory("devpipe-collaborators-origin-");
  gitIn(originDirectory, "init", "--quiet", "--bare");
  const repositoryDirectory = temporaryDirectory("devpipe-collaborators-repo-");
  gitIn(repositoryDirectory, "init", "--quiet");
  gitIn(repositoryDirectory, "remote", "add", "origin", originDirectory);
  gitIn(repositoryDirectory, "commit", "--quiet", "--allow-empty", "-m", "baseline");
  const mergeRequestFilePath = join(temporaryDirectory("devpipe-collaborators-spec-"), "merge-request.md");
  writeFileSync(mergeRequestFilePath, "# Add average\n\nWhat changed.\n");

  const forge = new InMemoryForge();
  const firstOutcome = publishMergeRequest(repositoryDirectory, "devpipe/0001-add-average", mergeRequestFilePath, forge);
  assert.deepEqual(firstOutcome, { published: true, branchName: "devpipe/0001-add-average", mergeRequestUrl: "memory://merge-requests/1" });
  assert.equal(gitIn(originDirectory, "rev-parse", "refs/heads/devpipe/0001-add-average"), gitIn(repositoryDirectory, "rev-parse", "HEAD"));
  assert.equal(publishMergeRequest(repositoryDirectory, "devpipe/0001-add-average", mergeRequestFilePath, forge).mergeRequestUrl, "memory://merge-requests/1");
  assert.deepEqual(forge.calls[0], ["openOrUpdateMergeRequest", "devpipe/0001-add-average", { title: "Add average", body: "What changed." }]);
  assert.equal(forge.calls.length, 2);

  const refusingForge = new InMemoryForge();
  refusingForge.openOrUpdateMergeRequest = () => {
    throw new Error("forge said no");
  };
  assert.equal(publishMergeRequest(repositoryDirectory, "devpipe/0001-add-average", mergeRequestFilePath, refusingForge).mergeRequestSkipReason, "forge said no");
});

test("the ticket note names the forge's merge request, is posted through the tracker, and the configured transition follows", (testContext) => {
  const repositoryDirectory = temporaryDirectory("devpipe-collaborators-note-");
  writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify({ tracker: { type: "jira", transitions: { onMergeRequestOpened: "In Review" } } }));
  const specDirectory = temporaryDirectory("devpipe-collaborators-spec-");
  writeFileSync(join(specDirectory, "ticket-note.md"), "Average is implemented.\n");
  const capturedLines = capturedConsoleLines(testContext);

  const forge = new InMemoryForge();
  forge.mergeRequestUrlByBranch.set("devpipe/0001-add-average", "memory://merge-requests/4");
  const tracker = new InMemoryTracker();
  tracker.transitionNames = ["In Review"];
  publishMergeRequestTicketNote(repositoryDirectory, "PLAT-9", specDirectory, "devpipe/0001-add-average", { forge, tracker });
  assert.deepEqual(tracker.calls, [
    ["commentOnTicket", "PLAT-9", "Average is implemented.\n\nMR: memory://merge-requests/4"],
    ["transitionTicket", "PLAT-9", "In Review"],
  ]);
  assert.deepEqual(capturedLines, ["ticket: note posted to PLAT-9", 'ticket: PLAT-9 transitioned to "In Review"']);

  const trackerWithoutTransition = new InMemoryTracker();
  publishMergeRequestTicketNote(repositoryDirectory, "PLAT-9", specDirectory, "devpipe/0002-unpublished", { forge, tracker: trackerWithoutTransition });
  assert.deepEqual(trackerWithoutTransition.calls[0], ["commentOnTicket", "PLAT-9", "Average is implemented.\n\nBranch: devpipe/0002-unpublished"]);
  assert.equal(capturedLines.length, 3);
});

test("a review is posted through the forge; a formal verdict the forge cannot apply is said so", (testContext) => {
  const devpipeHome = temporaryDirectory("devpipe-collaborators-home-");
  const savedHome = process.env.DEVPIPE_HOME;
  process.env.DEVPIPE_HOME = devpipeHome;
  testContext.after(() => (savedHome === undefined ? delete process.env.DEVPIPE_HOME : (process.env.DEVPIPE_HOME = savedHome)));
  const repositoryDirectory = temporaryDirectory("devpipe-collaborators-review-");
  const reviewWorkspace = join(reviewsRootForRepository(repositoryDirectory), "mr-7");
  mkdirSync(reviewWorkspace, { recursive: true });
  writeFileSync(join(reviewWorkspace, "review.md"), "# Review\n\nOne finding.\n\nVERDICT: REQUEST_CHANGES\n");
  const capturedLines = capturedConsoleLines(testContext);

  const forge = new InMemoryForge();
  postStandaloneReview(repositoryDirectory, "https://example.com/o/p/pull/7", false, forge);
  postStandaloneReview(repositoryDirectory, "7", true, forge);
  forge.appliesFormalReviews = false;
  postStandaloneReview(repositoryDirectory, "7", true, forge);
  const postedBody = readFileSync(join(reviewWorkspace, reviewPostBodyFileName), "utf8");
  assert.deepEqual(forge.calls, [
    ["postMergeRequestReview", "7", postedBody, undefined],
    ["postMergeRequestReview", "7", postedBody, "request-changes"],
    ["postMergeRequestReview", "7", postedBody, "request-changes"],
  ]);
  assert.deepEqual(capturedLines, [
    "review: posted to github MR #7 as comment",
    "review: posted to github MR #7 as formal REQUEST_CHANGES",
    "review: github has no request-changes action — verdict posted as a comment only",
    "review: posted to github MR #7 as comment",
  ]);

  writeFileSync(join(reviewWorkspace, "review.md"), "# Review\n\nVERDICT: APPROVE — all REQUEST_CHANGES findings are resolved\n");
  assert.throws(() => postStandaloneReview(repositoryDirectory, "7", true, forge), {
    message:
      "--formal requires a VERDICT: line in review.md; it has a VERDICT line naming both verdicts or a second marker: " +
      "review.md:3  VERDICT: APPROVE — all REQUEST_CHANGES findings are resolved",
  });
  writeFileSync(join(reviewWorkspace, "review.md"), "# Review\n\nNo verdict.\n");
  assert.throws(() => postStandaloneReview(repositoryDirectory, "7", true, forge), {
    message: "--formal requires a VERDICT: line in review.md; none found",
  });
});

test("a ticket breakdown is created and linked through the tracker, parents before children", (testContext) => {
  const documentDirectory = temporaryDirectory("devpipe-collaborators-tickets-");
  writeFileSync(
    join(documentDirectory, "tickets.md"),
    "# Ticket breakdown\n\n## TICKET: Build the parent\n\nParent body.\n\n## TICKET: Build the child\n\nChild body.\nPARENT: Build the parent\n",
  );
  capturedConsoleLines(testContext);
  const tracker = new InMemoryTracker();
  publishTicketBreakdown(documentDirectory, "design.md", tracker);
  assert.deepEqual(tracker.calls, [
    ["createTicket", "Build the parent", "Parent body."],
    ["createTicket", "Build the child", "Child body.\n\nParent: MEM-1"],
    ["linkTickets", "MEM-2", "MEM-1"],
  ]);
  const postedDocument = readFileSync(join(documentDirectory, "tickets.md"), "utf8");
  assert.match(postedDocument, /^CREATED: MEM-1 memory:\/\/tickets\/MEM-1$/m);
  assert.match(postedDocument, /^CREATED: MEM-2 memory:\/\/tickets\/MEM-2$/m);
});

test("cleanup reads a merge request's state from the forge it is handed", () => {
  const forge = new InMemoryForge();
  forge.mergeRequestStatus = { state: "merged", mergedAt: "2026-12-01T10:00:00Z" };
  assert.deepEqual(fetchMergeRequestStatus("/nowhere", "https://example.com/o/p/pull/12", forge), {
    url: "https://example.com/o/p/pull/12",
    state: "merged",
    mergedAt: "2026-12-01T10:00:00Z",
  });
  assert.deepEqual(forge.calls, [["fetchMergeRequestStatus", "12"]]);
});

test("a forge's issues as tracker: tickets go through the Forge contract, transitions and links are declined", (testContext) => {
  const capturedLines = capturedConsoleLines(testContext);
  const forge = new InMemoryForge();
  const tracker = new ForgeIssueTracker(forge);
  assert.equal(tracker.trackerType, "github");
  assert.deepEqual(tracker.fetchTicket("13"), { trackerType: "github", ticketReference: "#13", url: "memory://issues/13", title: "Issue 13", body: "" });
  assert.deepEqual(tracker.createTicket("New", "Body"), { trackerType: "github", ticketReference: "#1", url: "memory://issues/1", title: "New", body: "Body" });
  tracker.commentOnTicket("#13", "note");
  assert.equal(tracker.transitionTicket("#13", "In Review"), false);
  tracker.linkTickets("#13", "#12");
  assert.deepEqual(forge.calls, [["fetchIssue", "13"], ["createIssue", "New", "Body"], ["commentOnIssue", "#13", "note"]]);
  assert.deepEqual(capturedLines, ['ticket: github has no workflow transitions — skipping "In Review"']);
});
