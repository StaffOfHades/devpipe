import assert from "node:assert/strict";
import { test } from "node:test";
import { maximumRecordedComments } from "../../dist/tracker/ticketContext.js";
import {
  captureConsoleLines,
  countOccurrences,
  failureLines,
  installFakeTrackerClis,
  markdownSection,
  trackerRepository,
} from "../helpers/fakeTrackerCli.mjs";

const trackerModulePath = "../../dist/tracker/tracker.js";
const jiraBaseUrl = "https://jira.example.com";
const browseUrl = (issueKey) => `${jiraBaseUrl}/browse/${issueKey}`;

function richJiraFixture() {
  return {
    jira: {
      linkTypes: {
        Blocks: { inward: "is blocked by", outward: "blocks" },
        Relates: { inward: "relates to", outward: "relates to" },
      },
      issues: {
        "PROJ-27": {
          summary: "Fetch ticket context",
          description: "Jira body. Context in https://wiki.example.com/x and OTHER-9; encoding stays UTF-8.",
          comments: [
            { id: 101, author: "Ana Ruiz", created: "2026-11-01T10:00:00.000+0000", body: "First Jira comment." },
            { id: 102, author: "Ben Ode", created: "2026-11-02T11:30:00.000+0000", body: "Second Jira comment mentions PROJ-33." },
          ],
          links: [
            { type: "Blocks", direction: "outward", key: "PROJ-31" },
            { type: "Blocks", direction: "inward", key: "PROJ-32" },
          ],
          parent: "PROJ-1",
          subtasks: ["PROJ-41"],
          remoteLinks: [
            { url: "https://confluence.example.com/design", title: "Design doc" },
            { url: "https://wiki.example.com/x", title: "Wiki page" },
          ],
        },
        "PROJ-1": { summary: "Ticket context epic", description: "Epic body.", issueType: "Epic" },
        "PROJ-31": { summary: "Downstream work", description: "Body of PROJ-31." },
        "PROJ-32": { summary: "Upstream prerequisite", description: "Body of PROJ-32." },
        "PROJ-33": { summary: "Mentioned sibling", description: "Body of PROJ-33." },
        "PROJ-41": { summary: "Subtask", description: "Body of PROJ-41.", parent: "PROJ-27", issueType: "Sub-task" },
        "PROJ-42": { summary: "Story under the ticket", description: "Body of PROJ-42.", parent: "PROJ-27" },
        "OTHER-9": { summary: "Other project ticket", description: "Body of OTHER-9." },
      },
    },
  };
}

function withJiraEnvironment() {
  const savedEnvironment = {
    JIRA_BASE_URL: process.env.JIRA_BASE_URL,
    JIRA_EMAIL: process.env.JIRA_EMAIL,
    JIRA_API_TOKEN: process.env.JIRA_API_TOKEN,
  };
  Object.assign(process.env, { JIRA_BASE_URL: jiraBaseUrl, JIRA_EMAIL: "bot@example.com", JIRA_API_TOKEN: "token" });
  return () => {
    for (const [name, value] of Object.entries(savedEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

async function fetchJiraTicket(fixture) {
  const { projectTracker, trackerTicketMarkdown, issueExtrasMarkdown } = await import(trackerModulePath);
  const restoreJiraEnvironment = withJiraEnvironment();
  const fakeClis = installFakeTrackerClis(fixture);
  try {
    const repositoryDirectory = trackerRepository({ type: "jira", projectKey: "PROJ" });
    const { result: trackerTicket, capturedLines } = await captureConsoleLines(() =>
      projectTracker(repositoryDirectory).fetchTicket("PROJ-27"),
    );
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
    restoreJiraEnvironment();
  }
}

function curlCallsTo(calls, pathPattern) {
  return calls.filter(
    ({ cli, args }) =>
      cli === "curl" && args.some((argument) => argument.startsWith("http") && pathPattern.test(new URL(argument).pathname)),
  );
}

function linkedLineFor(linkedSection, url) {
  const matchingLines = linkedSection.split("\n").filter((line) => line.includes(url));
  assert.equal(matchingLines.length, 1, `exactly one linked line for ${url}:\n${linkedSection}`);
  return matchingLines[0];
}

test("jira: comments are recorded oldest first with author, timestamp and body (AC1, AC11)", async () => {
  const { issueText } = await fetchJiraTicket(richJiraFixture());
  const commentsSection = markdownSection(issueText, "Comments");
  assert.ok(commentsSection, `no ## Comments section:\n${issueText}`);
  const firstIndex = commentsSection.indexOf("First Jira comment.");
  const secondIndex = commentsSection.indexOf("Second Jira comment mentions PROJ-33.");
  assert.ok(firstIndex !== -1 && secondIndex > firstIndex, commentsSection);
  assert.ok(commentsSection.slice(0, firstIndex).includes("Ana Ruiz"));
  assert.match(commentsSection.slice(0, firstIndex), /2026-11-01.?10:00/);
  assert.ok(commentsSection.slice(firstIndex, secondIndex).includes("Ben Ode"));
});

test("jira: the unified parent field yields one parent entry with key, browse URL, summary and description (AC3, AC11)", async () => {
  const { issueText } = await fetchJiraTicket(richJiraFixture());
  const parentSection = markdownSection(issueText, "Parent");
  assert.ok(parentSection, `no ## Parent section:\n${issueText}`);
  for (const expected of ["PROJ-1", browseUrl("PROJ-1"), "Ticket context epic", "Epic body."]) {
    assert.ok(parentSection.includes(expected), `${expected} missing:\n${parentSection}`);
  }
});

test("jira: issue links take the inward or outward name by direction, subtasks and parent-of children read `child` once each, and mentions from any project read `mentioned` (AC5, R3, AC11)", async () => {
  const fetched = await fetchJiraTicket(richJiraFixture());
  const linkedSection = markdownSection(fetched.issueText, "Linked tickets");
  assert.ok(linkedSection, `no ## Linked tickets section:\n${fetched.issueText}`);
  const expectedLinkedTickets = [
    { relation: /\bblocks\b/, key: "PROJ-31", title: "Downstream work" },
    { relation: /is blocked by/, key: "PROJ-32", title: "Upstream prerequisite" },
    { relation: /\bchild\b/, key: "PROJ-41", title: "Subtask" },
    { relation: /\bchild\b/, key: "PROJ-42", title: "Story under the ticket" },
    { relation: /mentioned/, key: "PROJ-33", title: "Mentioned sibling" },
    { relation: /mentioned/, key: "OTHER-9", title: "Other project ticket" },
  ];
  for (const { relation, key, title } of expectedLinkedTickets) {
    const linkedLine = linkedLineFor(linkedSection, browseUrl(key));
    assert.match(linkedLine, relation);
    assert.ok(linkedLine.includes(key) && linkedLine.includes(title), linkedLine);
    assert.equal(countOccurrences(fetched.issueText, `Body of ${key}.`), 0, `body belongs in issue-extras.md only: ${key}`);
  }
  assert.doesNotMatch(linkedLineFor(linkedSection, browseUrl("PROJ-31")), /is blocked by/);
  assert.ok(!linkedSection.includes(browseUrl("PROJ-1")), "the parent is not repeated as a linked ticket");
  const extrasText = fetched.extrasText ?? "";
  for (const { key } of expectedLinkedTickets) assert.equal(countOccurrences(extrasText, `Body of ${key}.`), 1, `full entry once: ${key}`);
});

test("jira: a key-shaped mention that names no ticket (404) is probed once, silently — no entry, no failure line", async () => {
  const { issueText, capturedLines, calls } = await fetchJiraTicket(richJiraFixture());
  assert.equal(curlCallsTo(calls, /\/rest\/api\/2\/issue\/UTF-8$/).length, 1, "probed once, never retried");
  assert.ok(markdownSection(issueText, "Linked tickets")?.includes(browseUrl("OTHER-9")), "a real cross-project mention is recorded");
  assert.ok(!(markdownSection(issueText, "Linked tickets") ?? "").includes("UTF-8"));
  assert.deepEqual(failureLines(capturedLines), []);
});

test("jira: remote links are recorded as URL with their title, deduplicated against URLs in the text, and never requested (AC7, AC11)", async () => {
  const { issueText, calls } = await fetchJiraTicket(richJiraFixture());
  const remoteLinksSection = markdownSection(issueText, "Remote links");
  assert.ok(remoteLinksSection, `no ## Remote links section:\n${issueText}`);
  const designLines = remoteLinksSection.split("\n").filter((line) => line.includes("https://confluence.example.com/design"));
  assert.equal(designLines.length, 1);
  assert.ok(designLines[0].includes("Design doc"));
  assert.equal(countOccurrences(remoteLinksSection, "https://wiki.example.com/x"), 1);
  assert.deepEqual(
    calls.filter(({ args }) => args.some((argument) => /confluence\.example|wiki\.example/.test(argument))),
    [],
  );
});

test("jira: comments 10 over the cap behind a cap-sized page endpoint and a 20-comment embedded page yield the newest up to the cap, oldest first, with 10 omitted (AC8d, R5a)", async () => {
  const fixture = richJiraFixture();
  fixture.jira.commentPageLimit = maximumRecordedComments;
  fixture.jira.embeddedCommentLimit = 20;
  fixture.jira.issues["PROJ-27"].comments = Array.from({ length: maximumRecordedComments + 10 }, (_, index) => ({
    id: 1000 + index,
    author: "Ana Ruiz",
    created: new Date(Date.UTC(2026, 9, 1) + index * 3600_000).toISOString().replace("Z", "+0000"),
    body: `jira note n${String(index + 1).padStart(3, "0")}`,
  }));
  const { issueText } = await fetchJiraTicket(fixture);
  const commentsSection = markdownSection(issueText, "Comments");
  assert.ok(commentsSection, issueText);
  for (let commentNumber = 1; commentNumber <= 10; commentNumber++) {
    assert.ok(
      !commentsSection.includes(`n${String(commentNumber).padStart(3, "0")}`),
      `comment ${commentNumber} is older than the newest ${maximumRecordedComments}`,
    );
  }
  const keptPositions = Array.from({ length: maximumRecordedComments }, (_, index) =>
    commentsSection.indexOf(`n${String(index + 11).padStart(3, "0")}`),
  );
  assert.ok(
    keptPositions.every((position) => position !== -1),
    "the newest up to the cap are all kept",
  );
  assert.deepEqual(
    [...keptPositions].sort((left, right) => left - right),
    keptPositions,
    "oldest first",
  );
  assert.match(commentsSection, /10 earlier comments omitted/);
});

test("jira: a linked issue answering 500 every time is retried, then named in one failure line; the rest is recorded (AC8, R5)", async () => {
  const fixture = richJiraFixture();
  fixture.failures = [{ cli: "curl", target: "^GET /rest/api/2/issue/PROJ-31$", times: -1, kind: "status", status: 500 }];
  const fetched = await fetchJiraTicket(fixture);
  const printedFailures = failureLines(fetched.capturedLines);
  assert.equal(printedFailures.length, 1, fetched.capturedLines.join("\n"));
  assert.match(printedFailures[0], /PROJ-31/);
  assert.ok(curlCallsTo(fetched.calls, /\/rest\/api\/2\/issue\/PROJ-31$/).length >= 2, "retried");
  assert.ok(markdownSection(fetched.issueText, "Comments")?.includes("First Jira comment."));
  assert.ok(fetched.extrasText?.includes("Body of PROJ-32."));
});

test("jira: a linked issue answering 500 once then 200 is recorded with no failure line (AC8a)", async () => {
  const fixture = richJiraFixture();
  fixture.failures = [{ cli: "curl", target: "^GET /rest/api/2/issue/PROJ-31$", times: 1, kind: "status", status: 500 }];
  const fetched = await fetchJiraTicket(fixture);
  assert.ok(curlCallsTo(fetched.calls, /\/rest\/api\/2\/issue\/PROJ-31$/).length >= 2, "retried");
  assert.deepEqual(failureLines(fetched.capturedLines), []);
  assert.ok(fetched.extrasText?.includes("Body of PROJ-31."));
});

test("jira: a remote-link endpoint answering 404 means absent — no retry, no failure line, other parts recorded (R7)", async () => {
  const fixture = richJiraFixture();
  fixture.jira.issues["PROJ-27"].remoteLinksStatus = 404;
  const { issueText, capturedLines, calls } = await fetchJiraTicket(fixture);
  assert.equal(curlCallsTo(calls, /\/rest\/api\/2\/issue\/PROJ-27\/remotelink$/).length, 1);
  assert.deepEqual(failureLines(capturedLines), []);
  assert.ok(markdownSection(issueText, "Comments")?.includes("First Jira comment."), issueText);
});
