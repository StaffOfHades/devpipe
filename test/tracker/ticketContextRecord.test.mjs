import assert from "node:assert/strict";
import { test } from "node:test";
import {
  maximumFullChildTickets,
  maximumFullLinkedTickets,
  maximumRecordedComments,
  maximumRecordedRemoteLinks,
  maximumRecordedTextCharacters,
} from "../../dist/tracker/ticketContext.js";
import { summaryTriggerCharacterCount } from "../../dist/tracker/tracker.js";
import { captureConsoleLines, installFakeTrackerClis, trackerRepository } from "../helpers/fakeTrackerCli.mjs";

// specs/0031: ticketContextRecord(trackerTicket) is the typed carrier index.ts threads into the
// pipeline — whether the summary runs (AC1, AC1b; size-only since 2026-12-07) and every cap's omitted count (AC6c). Built from
// the fetched ticket's fields, never from issue.md text, so a ticket body cannot spoof it.
const trackerModulePath = "../../dist/tracker/tracker.js";

async function fetchGithubTicket(ticketFields, otherIssues = {}) {
  const { projectTracker, trackerTicketMarkdown } = await import(trackerModulePath);
  const fakeClis = installFakeTrackerClis({
    github: {
      repository: "owner/repo",
      issues: { "owner/repo#27": { title: "Fetch ticket context", body: "Plain body.", ...ticketFields }, ...otherIssues },
      pullRequests: {},
    },
  });
  try {
    const repositoryDirectory = trackerRepository("github");
    const { result: trackerTicket } = await captureConsoleLines(() => projectTracker(repositoryDirectory).fetchTicket("27"));
    return { trackerTicket, issueText: trackerTicketMarkdown(trackerTicket) };
  } finally {
    fakeClis.restore();
  }
}

const noCapHit = {
  omittedCommentCount: 0,
  omittedChildCount: 0,
  omittedLinkedCount: 0,
  omittedRemoteLinkCount: 0,
  truncatedTextCount: 0,
};

test("a ticket with no context and a short issue.md is not summarized, and records no cap hit (AC1b)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const { trackerTicket } = await fetchGithubTicket({});
  assert.deepEqual(ticketContextRecord(trackerTicket), { summaryTriggered: false, ...noCapHit });
});

test("a parent, a child, a linked ticket or a body URL on a small ticket does not trigger the summary (owner, 2026-12-07)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const relatedIssue = { "owner/repo#10": { title: "Related", body: "Related body." } };
  const contextFields = {
    parent: { parent: "owner/repo#10" },
    child: { subIssues: ["owner/repo#10"] },
    linked: { blockedBy: ["owner/repo#10"] },
    "remote link": { body: "Design at https://example.com/design only." },
  };
  for (const [contextKind, ticketFields] of Object.entries(contextFields)) {
    const { trackerTicket } = await fetchGithubTicket(ticketFields, relatedIssue);
    assert.equal(ticketContextRecord(trackerTicket).summaryTriggered, false, `a ${contextKind} alone does not trigger the summary`);
  }
});

test("issue.md and issue-extras.md together over the summary trigger are summarized; exactly at it they are not (owner, 2026-12-07)", async () => {
  const { ticketContextRecord, issueExtrasMarkdown } = await import(trackerModulePath);
  const childWithBody = async (childBody) => {
    const fetched = await fetchGithubTicket({ subIssues: ["owner/repo#10"] }, { "owner/repo#10": { title: "Child", body: childBody } });
    const extrasText = issueExtrasMarkdown(fetched.trackerTicket) ?? "";
    return { ...fetched, combinedLength: fetched.issueText.length + extrasText.length, extrasText };
  };
  const probe = await childWithBody("x");
  const recordOverhead = probe.combinedLength - 1;
  const atLimit = await childWithBody("x".repeat(summaryTriggerCharacterCount - recordOverhead));
  assert.equal(atLimit.combinedLength, summaryTriggerCharacterCount, "precondition: the two files are exactly at the trigger");
  assert.ok(
    atLimit.issueText.length < summaryTriggerCharacterCount && atLimit.extrasText.length < summaryTriggerCharacterCount,
    "precondition: neither file alone reaches the trigger",
  );
  assert.equal(ticketContextRecord(atLimit.trackerTicket).summaryTriggered, false);
  const overLimit = await childWithBody("x".repeat(summaryTriggerCharacterCount + 1 - recordOverhead));
  assert.equal(overLimit.combinedLength, summaryTriggerCharacterCount + 1, "precondition: the two files are one char over the trigger");
  assert.equal(ticketContextRecord(overLimit.trackerTicket).summaryTriggered, true);
});

test("comments alone trigger only through size: short comments 10 over the cap are not summarized but count 10 omitted (AC1, AC6c)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const comments = Array.from({ length: maximumRecordedComments + 10 }, (_, index) => ({
    id: index + 1,
    author: "ana",
    createdAt: new Date(Date.UTC(2026, 9, 1) + index * 3600_000).toISOString(),
    body: `short comment ${index + 1}`,
  }));
  const { trackerTicket, issueText } = await fetchGithubTicket({ comments });
  assert.ok(issueText.length <= summaryTriggerCharacterCount, `precondition: issue.md is ${issueText.length} chars`);
  assert.deepEqual(ticketContextRecord(trackerTicket), { summaryTriggered: false, ...noCapHit, omittedCommentCount: 10 });
});

test("issue.md over the summary trigger is summarized on its own; exactly at it it is not (AC1)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const { issueText: oneCharacterBodyIssue } = await fetchGithubTicket({ body: "x" });
  const issueOverhead = oneCharacterBodyIssue.length - 1;
  const atLimit = await fetchGithubTicket({ body: "x".repeat(summaryTriggerCharacterCount - issueOverhead) });
  assert.equal(atLimit.issueText.length, summaryTriggerCharacterCount, "precondition: issue.md is exactly at the trigger");
  assert.equal(ticketContextRecord(atLimit.trackerTicket).summaryTriggered, false);
  const overLimit = await fetchGithubTicket({ body: "x".repeat(summaryTriggerCharacterCount + 1 - issueOverhead) });
  assert.equal(overLimit.issueText.length, summaryTriggerCharacterCount + 1, "precondition: issue.md is one char over the trigger");
  assert.equal(ticketContextRecord(overLimit.trackerTicket).summaryTriggered, true);
});

test("a Bitbucket ticket is never summarized, however long, and records no cap hit (AC1b)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const bitbucketTicket = {
    trackerType: "bitbucket",
    ticketReference: "#27",
    url: "https://bitbucket.org/owner/repo/issues/27",
    title: "Fetch ticket context",
    body: `${"y".repeat(summaryTriggerCharacterCount + 5000)} https://example.com/design`,
  };
  assert.deepEqual(ticketContextRecord(bitbucketTicket), { summaryTriggered: false, ...noCapHit });
});

test("the record counts every cap that omits or truncates: comments, children, linked tickets, remote links, over-long texts (AC6c)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const childReferences = Array.from({ length: maximumFullChildTickets + 2 }, (_, index) => `owner/repo#${100 + index}`);
  const linkedReferences = Array.from({ length: maximumFullLinkedTickets + 1 }, (_, index) => `owner/repo#${200 + index}`);
  const otherIssues = Object.fromEntries(
    [...childReferences, ...linkedReferences].map((reference) => [
      reference,
      {
        title: `Ticket ${reference}`,
        body: reference === "owner/repo#100" ? "c".repeat(maximumRecordedTextCharacters + 500) : "Short body.",
      },
    ]),
  );
  const urlLines = Array.from({ length: maximumRecordedRemoteLinks + 3 }, (_, index) => `https://body.example.com/doc${index + 1}`).join(
    "\n",
  );
  const comments = Array.from({ length: maximumRecordedComments + 5 }, (_, index) => ({
    id: index + 1,
    author: "ana",
    createdAt: new Date(Date.UTC(2026, 9, 1) + index * 3600_000).toISOString(),
    body: index === maximumRecordedComments + 4 ? "z".repeat(maximumRecordedTextCharacters + 1000) : `short comment ${index + 1}`,
  }));
  const { trackerTicket } = await fetchGithubTicket(
    {
      body: `${urlLines}\n${"y".repeat(maximumRecordedTextCharacters + 2000)}`,
      comments,
      subIssues: childReferences,
      blockedBy: linkedReferences,
    },
    otherIssues,
  );
  assert.deepEqual(ticketContextRecord(trackerTicket), {
    summaryTriggered: true,
    omittedCommentCount: 5,
    omittedChildCount: 2,
    omittedLinkedCount: 1,
    omittedRemoteLinkCount: 3,
    truncatedTextCount: 3,
  });
});
