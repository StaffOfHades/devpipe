import assert from "node:assert/strict";
import { test } from "node:test";
import { maximumFullChildTickets } from "../../dist/tracker/ticketContext.js";
import {
  captureConsoleLines,
  countOccurrences,
  failureLines,
  installFakeTrackerClis,
  markdownSection,
  trackerRepository,
} from "../helpers/fakeTrackerCli.mjs";

const trackerModulePath = "../../dist/tracker/tracker.js";
const projectUrl = "https://gitlab.com/group/project";

// Work-item hierarchy stub (UNCONFIRMED shape, web-research.md §2): the fake answers every
// `glab api graphql` call with this body, children cut to the query's `children(first: N)`.
function hierarchyResponse(parentWorkItem, childWorkItems) {
  return {
    data: {
      project: {
        workItems: {
          nodes: [
            {
              iid: "27",
              widgets: [
                { type: "DESCRIPTION", description: "GitLab body." },
                { type: "HIERARCHY", parent: parentWorkItem, children: { count: childWorkItems.length, nodes: childWorkItems } },
              ],
            },
          ],
        },
      },
    },
  };
}

function richGitlabFixture() {
  return {
    gitlab: {
      projectPath: "group/project",
      issues: {
        27: {
          title: "Fetch ticket context",
          description: "GitLab body. See #33 and https://gitlab.example.com/wiki/design for the plan.",
          notes: [
            { author: "ana", createdAt: "2026-11-01T10:00:00.000Z", body: "First note." },
            { author: "ben", createdAt: "2026-11-01T11:00:00.000Z", body: "changed the description", system: true },
            {
              author: "cleo",
              createdAt: "2026-11-02T09:00:00.000Z",
              body: "Second note, see https://gitlab.example.com/wiki/design again.",
            },
          ],
          links: [
            { iid: "31", linkType: "blocks" },
            { iid: "32", linkType: "relates_to" },
          ],
          closedBy: ["12"],
        },
        31: { title: "Blocked downstream", description: "Body of 31." },
        32: { title: "Related work", description: "Body of 32." },
        33: { title: "Mentioned sibling", description: "Body of 33." },
        41: { title: "Child task", description: "Body of child 41." },
      },
      mergeRequests: { 12: { title: "Implement ticket context", description: "Body of MR 12." } },
      graphql: hierarchyResponse(
        {
          iid: "5",
          title: "Ticket context epic",
          webUrl: "https://gitlab.com/groups/group/-/epics/5",
          reference: "group&5",
          widgets: [{ type: "DESCRIPTION", description: "Epic body." }],
        },
        [
          {
            iid: "41",
            title: "Child task",
            webUrl: `${projectUrl}/-/issues/41`,
            reference: "group/project#41",
            widgets: [{ type: "DESCRIPTION", description: "Body of child 41." }],
          },
        ],
      ),
    },
  };
}

async function fetchGitlabTicket(fixture) {
  const { projectTracker, trackerTicketMarkdown, issueExtrasMarkdown } = await import(trackerModulePath);
  const fakeClis = installFakeTrackerClis(fixture);
  try {
    const repositoryDirectory = trackerRepository("gitlab");
    const { result: trackerTicket, capturedLines } = await captureConsoleLines(() => projectTracker(repositoryDirectory).fetchTicket("27"));
    return {
      trackerTicket,
      issueText: trackerTicketMarkdown(trackerTicket),
      get extrasText() {
        return issueExtrasMarkdown(trackerTicket);
      },
      capturedLines,
      calls: fakeClis.calls(),
    };
  } finally {
    fakeClis.restore();
  }
}

function linkedLineFor(linkedSection, url) {
  const matchingLines = linkedSection.split("\n").filter((line) => line.includes(url));
  assert.equal(matchingLines.length, 1, `exactly one linked line for ${url}:\n${linkedSection}`);
  return matchingLines[0];
}

test("gitlab: notes are recorded oldest first with author and timestamp, and system notes never appear (AC1, AC11)", async () => {
  const { issueText } = await fetchGitlabTicket(richGitlabFixture());
  const commentsSection = markdownSection(issueText, "Comments");
  assert.ok(commentsSection, `no ## Comments section:\n${issueText}`);
  const firstIndex = commentsSection.indexOf("First note.");
  const secondIndex = commentsSection.indexOf("Second note, see");
  assert.ok(firstIndex !== -1 && secondIndex > firstIndex, `oldest first:\n${commentsSection}`);
  assert.ok(commentsSection.slice(0, firstIndex).includes("ana"));
  assert.match(commentsSection.slice(0, firstIndex), /2026-11-01.?10:00/);
  assert.ok(commentsSection.slice(firstIndex, secondIndex).includes("cleo"));
  assert.ok(!issueText.includes("changed the description"), "a system note is not a comment");
});

test("gitlab: the work-item parent is recorded with reference, URL, title and body (AC3, AC11)", async () => {
  const { issueText } = await fetchGitlabTicket(richGitlabFixture());
  const parentSection = markdownSection(issueText, "Parent");
  assert.ok(parentSection, `no ## Parent section:\n${issueText}`);
  for (const expected of ["group&5", "https://gitlab.com/groups/group/-/epics/5", "Ticket context epic", "Epic body."]) {
    assert.ok(parentSection.includes(expected), `${expected} missing:\n${parentSection}`);
  }
});

test("gitlab: issue links keep their link type, closing MRs read `closed by`, children `child`, mentions `mentioned` — one line each, bodies in issue-extras.md (AC5, AC11)", async () => {
  const fetched = await fetchGitlabTicket(richGitlabFixture());
  const linkedSection = markdownSection(fetched.issueText, "Linked tickets");
  assert.ok(linkedSection, `no ## Linked tickets section:\n${fetched.issueText}`);
  const expectedLinkedTickets = [
    { relation: /blocks/, reference: "#31", title: "Blocked downstream", url: `${projectUrl}/-/issues/31`, body: "Body of 31." },
    { relation: /relates[_ ]to/, reference: "#32", title: "Related work", url: `${projectUrl}/-/issues/32`, body: "Body of 32." },
    {
      relation: /closed by/,
      reference: "!12",
      title: "Implement ticket context",
      url: `${projectUrl}/-/merge_requests/12`,
      body: "Body of MR 12.",
    },
    { relation: /child/, reference: "#41", title: "Child task", url: `${projectUrl}/-/issues/41`, body: "Body of child 41." },
    { relation: /mentioned/, reference: "#33", title: "Mentioned sibling", url: `${projectUrl}/-/issues/33`, body: "Body of 33." },
  ];
  for (const linkedTicket of expectedLinkedTickets) {
    const linkedLine = linkedLineFor(linkedSection, linkedTicket.url);
    assert.match(linkedLine, linkedTicket.relation);
    assert.ok(linkedLine.includes(linkedTicket.reference) && linkedLine.includes(linkedTicket.title), linkedLine);
    assert.equal(countOccurrences(fetched.issueText, linkedTicket.body), 0, `body belongs in issue-extras.md only: ${linkedTicket.body}`);
  }
  const extrasText = fetched.extrasText;
  for (const linkedTicket of expectedLinkedTickets) {
    assert.equal(countOccurrences(extrasText ?? "", linkedTicket.body), 1, `body once in issue-extras.md: ${linkedTicket.body}`);
  }
});

test("gitlab: a URL in the description and a note is recorded once and never requested (AC7)", async () => {
  const { issueText, calls } = await fetchGitlabTicket(richGitlabFixture());
  const remoteLinksSection = markdownSection(issueText, "Remote links");
  assert.ok(remoteLinksSection, issueText);
  assert.equal(countOccurrences(remoteLinksSection, "https://gitlab.example.com/wiki/design"), 1);
  assert.deepEqual(
    calls.filter(({ args }) => args.some((argument) => argument.includes("gitlab.example.com"))),
    [],
  );
});

test("gitlab: an instance without a hierarchy parent or children records none, silently (AC4, R7)", async () => {
  const fixture = {
    gitlab: {
      projectPath: "group/project",
      issues: {
        27: {
          title: "Fetch ticket context",
          description: "Free tier body.",
          notes: [{ author: "ana", createdAt: "2026-11-01T10:00:00.000Z", body: "Only note." }],
        },
      },
      mergeRequests: {},
      graphql: hierarchyResponse(null, []),
    },
  };
  const { issueText, capturedLines } = await fetchGitlabTicket(fixture);
  assert.ok(markdownSection(issueText, "Comments")?.includes("Only note."), issueText);
  assert.equal(markdownSection(issueText, "Parent"), undefined);
  assert.equal(markdownSection(issueText, "Linked tickets"), undefined);
  assert.deepEqual(failureLines(capturedLines), []);
});

test("gitlab: child work items 3 over the cap are recorded in full up to it and all by reference, stating 3 omitted (AC8c, R5a)", async () => {
  const childIids = Array.from({ length: maximumFullChildTickets + 3 }, (_, index) => String(201 + index));
  const fixture = richGitlabFixture();
  fixture.gitlab.graphql = hierarchyResponse(
    null,
    childIids.map((iid) => ({
      iid,
      title: `Child ${iid}`,
      webUrl: `${projectUrl}/-/issues/${iid}`,
      reference: `group/project#${iid}`,
      widgets: [{ type: "DESCRIPTION", description: `Body of child ${iid}.` }],
    })),
  );
  const fetched = await fetchGitlabTicket(fixture);
  const linkedSection = markdownSection(fetched.issueText, "Linked tickets");
  assert.ok(linkedSection, fetched.issueText);
  for (const iid of childIids) linkedLineFor(linkedSection, `${projectUrl}/-/issues/${iid}`);
  assert.match(linkedSection, /\b3\b[^\n]*child[^\n]*omitted|omitted[^\n]*\b3\b/);
  assert.equal(childIids.filter((iid) => fetched.extrasText?.includes(`Body of child ${iid}.`)).length, maximumFullChildTickets);
});

test("gitlab: notes that keep failing print one failure line naming comments, after a retry, and links are still recorded (AC8)", async () => {
  const fixture = richGitlabFixture();
  fixture.failures = [{ cli: "glab", target: "^api:projects/[^/]+/issues/27/notes$", times: -1, kind: "error" }];
  const { issueText, capturedLines, calls } = await fetchGitlabTicket(fixture);
  const printedFailures = failureLines(capturedLines);
  assert.equal(printedFailures.length, 1, capturedLines.join("\n"));
  assert.match(printedFailures[0], /comment|note/i);
  assert.ok(calls.filter(({ args }) => args.some((argument) => /issues\/27\/notes/.test(argument))).length >= 2, "retried");
  assert.equal(markdownSection(issueText, "Comments"), undefined);
  assert.ok(linkedLineFor(markdownSection(issueText, "Linked tickets") ?? "", `${projectUrl}/-/issues/31`).includes("blocks"));
});
