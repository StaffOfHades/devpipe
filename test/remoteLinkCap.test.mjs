import { test } from "node:test";
import assert from "node:assert/strict";
import { captureConsoleLines, installFakeTrackerClis, markdownSection, trackerRepository } from "./helpers/fakeTrackerCli.mjs";

// specs/0031 AC6, AC6b: issue.md records at most 20 remote links after deduplication, ranked
// tracker-stored, body, recorded comments newest first, comments the 50-cap dropped.
const trackerModulePath = "../dist/tracker.js";
const jiraBaseUrl = "https://jira.example.com";

async function fetchTicket(trackerSetting, fixture, ticketReference, environment = {}) {
  const { projectTracker, trackerTicketMarkdown } = await import(trackerModulePath);
  const savedEnvironment = Object.fromEntries(Object.keys(environment).map((name) => [name, process.env[name]]));
  Object.assign(process.env, environment);
  const fakeClis = installFakeTrackerClis(fixture);
  try {
    const repositoryDirectory = trackerRepository(trackerSetting);
    const { result: trackerTicket } = await captureConsoleLines(() => projectTracker(repositoryDirectory).fetchTicket(ticketReference));
    return { trackerTicket, issueText: trackerTicketMarkdown(trackerTicket) };
  } finally {
    fakeClis.restore();
    for (const [name, value] of Object.entries(savedEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const githubTicket = (ticketFields) =>
  fetchTicket(
    "github",
    {
      github: {
        repository: "owner/repo",
        issues: { "owner/repo#27": { title: "Fetch ticket context", body: "Plain body.", ...ticketFields } },
        pullRequests: {},
      },
    },
    "27",
  );

const bodyUrl = (linkNumber) => `https://body.example.com/doc${linkNumber}`;

// One URL per line, plus a repeat of the first: deduplication happens before the cap counts.
function bodyWithUrls(urlCount) {
  const lines = Array.from({ length: urlCount }, (_, index) => `Link ${index + 1}: ${bodyUrl(index + 1)}`);
  return `Links below.\n${lines.join("\n")}\nAgain: ${bodyUrl(1)}`;
}

function remoteLinkLines(issueText) {
  const section = markdownSection(issueText, "Remote links");
  assert.ok(section, `no ## Remote links section:\n${issueText}`);
  return section.split("\n").filter((line) => line.trim() !== "");
}

test("remote links: exactly 20 after deduplication render as today, with no omitted line and an omitted count of 0 (AC6b)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const { trackerTicket, issueText } = await githubTicket({ body: bodyWithUrls(20) });
  assert.deepEqual(
    remoteLinkLines(issueText),
    Array.from({ length: 20 }, (_, index) => `- ${bodyUrl(index + 1)}`),
  );
  assert.equal(ticketContextRecord(trackerTicket).omittedRemoteLinkCount, 0);
});

test("remote links: 23 after deduplication keep the first 20 and close the section with `- 3 remote links omitted` (AC6)", async () => {
  const { ticketContextRecord } = await import(trackerModulePath);
  const { trackerTicket, issueText } = await githubTicket({ body: bodyWithUrls(23) });
  assert.deepEqual(remoteLinkLines(issueText), [
    ...Array.from({ length: 20 }, (_, index) => `- ${bodyUrl(index + 1)}`),
    "- 3 remote links omitted",
  ]);
  assert.equal(ticketContextRecord(trackerTicket).omittedRemoteLinkCount, 3);
});

// The rank decides which links survive the cap; survivors render in the pre-cap order (body, then
// comments as fetched), so a section at or under 20 keeps its bytes (AC6b).
const githubCommentsWithUrls = (repeatedBodyUrl) => [
  { id: 1, author: "ana", createdAt: "2026-11-01T10:00:00Z", body: "Older: https://comments.example.com/older" },
  { id: 2, author: "ben", createdAt: "2026-11-02T10:00:00Z", body: `Middle, repeats the body: ${repeatedBodyUrl}` },
  { id: 3, author: "cleo", createdAt: "2026-11-03T10:00:00Z", body: "Newest: https://comments.example.com/newest and https://comments.example.com/older" },
];

test("github: under the cap, body and comment URLs render in today's order, comments as fetched (AC6b)", async () => {
  const { issueText } = await githubTicket({
    body: "Start at https://body.example.com/a then https://body.example.com/b.",
    comments: githubCommentsWithUrls("https://body.example.com/a"),
  });
  assert.deepEqual(remoteLinkLines(issueText), [
    "- https://body.example.com/a",
    "- https://body.example.com/b",
    "- https://comments.example.com/older",
    "- https://comments.example.com/newest",
  ]);
});

test("github: remote links rank body URLs, then recorded comments newest first; a repeated URL keeps its first rank (AC6)", async () => {
  const { trackerTicket, issueText } = await githubTicket({
    body: bodyWithUrls(19),
    comments: githubCommentsWithUrls(bodyUrl(1)),
  });
  const { ticketContextRecord } = await import(trackerModulePath);
  assert.deepEqual(remoteLinkLines(issueText), [
    ...Array.from({ length: 19 }, (_, index) => `- ${bodyUrl(index + 1)}`),
    "- https://comments.example.com/newest",
    "- 1 remote link omitted",
  ]);
  assert.equal(ticketContextRecord(trackerTicket).omittedRemoteLinkCount, 1);
});

test("jira: stored links, body URLs, recorded comments newest first, then comments the 50-comment cap dropped, newest first (AC6)", async () => {
  const commentBodies = new Map([
    [0, "Oldest, dropped: https://dropped.example.com/oldest"],
    [3, "Dropped, repeats a recorded URL: https://kept.example.com/old"],
    [4, "Newest dropped: https://dropped.example.com/newest"],
    [10, "Recorded, older: https://kept.example.com/old"],
    [54, `Recorded, newest: https://kept.example.com/new and the body's ${bodyUrl(1)} again`],
  ]);
  const comments = Array.from({ length: 55 }, (_, index) => ({
    id: 1000 + index,
    author: "Ana Ruiz",
    created: new Date(Date.UTC(2026, 9, 1) + index * 3600_000).toISOString().replace("Z", "+0000"),
    body: commentBodies.get(index) ?? `plain comment ${index + 1}`,
  }));
  const { issueText } = await fetchTicket(
    { type: "jira", projectKey: "PROJ" },
    {
      jira: {
        linkTypes: {},
        issues: {
          "PROJ-27": {
            summary: "Fetch ticket context",
            description: bodyWithUrls(16),
            comments,
            remoteLinks: [{ url: "https://confluence.example.com/design", title: "Design doc" }],
          },
        },
      },
    },
    "PROJ-27",
    { JIRA_BASE_URL: jiraBaseUrl, JIRA_EMAIL: "bot@example.com", JIRA_API_TOKEN: "token" },
  );
  assert.match(issueText, /5 earlier comments omitted/, "precondition: the 50-comment cap dropped five");
  // 21 links after deduplication: the rank leaves out only the oldest dropped comment's URL, and
  // the survivors keep the pre-cap order (comments as fetched, oldest first).
  assert.deepEqual(remoteLinkLines(issueText), [
    "- Design doc — https://confluence.example.com/design",
    ...Array.from({ length: 16 }, (_, index) => `- ${bodyUrl(index + 1)}`),
    "- https://kept.example.com/old",
    "- https://dropped.example.com/newest",
    "- https://kept.example.com/new",
    "- 1 remote link omitted",
  ]);
});

test("jira: tracker-stored remote links rank first and survive the cap; text URLs fill the rest (AC6)", async () => {
  const { issueText } = await fetchTicket(
    { type: "jira", projectKey: "PROJ" },
    {
      jira: {
        linkTypes: {},
        issues: {
          "PROJ-27": {
            summary: "Fetch ticket context",
            description: bodyWithUrls(21),
            remoteLinks: [
              { url: "https://confluence.example.com/design", title: "Design doc" },
              { url: "https://confluence.example.com/runbook", title: "Runbook" },
            ],
          },
        },
      },
    },
    "PROJ-27",
    { JIRA_BASE_URL: jiraBaseUrl, JIRA_EMAIL: "bot@example.com", JIRA_API_TOKEN: "token" },
  );
  assert.deepEqual(remoteLinkLines(issueText), [
    "- Design doc — https://confluence.example.com/design",
    "- Runbook — https://confluence.example.com/runbook",
    ...Array.from({ length: 18 }, (_, index) => `- ${bodyUrl(index + 1)}`),
    "- 3 remote links omitted",
  ]);
});

test("gitlab: the same cap applies — 22 description URLs keep 20 plus `- 2 remote links omitted` (AC6b)", async () => {
  const { issueText } = await fetchTicket(
    "gitlab",
    {
      gitlab: {
        projectPath: "group/project",
        issues: { 27: { title: "Fetch ticket context", description: bodyWithUrls(22), notes: [] } },
        mergeRequests: {},
      },
    },
    "27",
  );
  assert.deepEqual(remoteLinkLines(issueText), [
    ...Array.from({ length: 20 }, (_, index) => `- ${bodyUrl(index + 1)}`),
    "- 2 remote links omitted",
  ]);
});
