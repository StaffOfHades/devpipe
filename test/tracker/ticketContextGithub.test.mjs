import assert from "node:assert/strict";
import { test } from "node:test";
import {
  maximumFullChildTickets,
  maximumFullLinkedTickets,
  maximumRecordedComments,
  maximumRecordedTextCharacters,
} from "../../dist/tracker/ticketContext.js";
import {
  captureConsoleLines,
  countOccurrences,
  failureLines,
  installFakeTrackerClis,
  markdownSection,
  trackerRepository,
} from "../helpers/fakeTrackerCli.mjs";

const trackerModulePath = "../../dist/tracker/tracker.js";
const truncationMarker = (fullTextUrl) => `[truncated at ${maximumRecordedTextCharacters} chars — full text: ${fullTextUrl}]`;

const issueUrl = (repositoryAndNumber) => {
  const [repository, number] = repositoryAndNumber.split("#");
  return `https://github.com/${repository}/issues/${number}`;
};

function richGithubFixture() {
  return {
    github: {
      repository: "owner/repo",
      issues: {
        "owner/repo#27": {
          title: "Fetch ticket context",
          body:
            "Fetch everything around the ticket.\n" +
            "See the [design](https://example.com/design) and https://example.com/design for details.\n" +
            "Related to #33 and the epic #10.",
          comments: [
            { id: 1, author: "ana", createdAt: "2026-11-01T10:00:00Z", body: "First comment: see https://docs.example.org/api." },
            { id: 2, author: "ben", createdAt: "2026-11-02T11:30:00Z", body: "Second comment, also touches #32." },
            { id: 3, author: "cleo", createdAt: "2026-11-03T08:15:00Z", body: "Third comment: https://example.com/design is final." },
          ],
          parent: "owner/repo#10",
          subIssues: ["owner/repo#32", "owner/other#7"],
          blockedBy: ["owner/repo#31"],
          blocking: ["owner/repo#34"],
          closedBy: ["owner/repo#45"],
        },
        "owner/repo#10": { title: "Ticket context epic", body: "Parent body: the epic goal." },
        "owner/repo#31": {
          title: "Blocking prerequisite",
          body: "Body of 31, which mentions #40.",
          comments: [{ id: 31, author: "dan", createdAt: "2026-10-01T00:00:00Z", body: "Comment on 31 is one hop too far." }],
          subIssues: ["owner/repo#41"],
        },
        "owner/repo#32": { title: "Child task", body: "Body of 32." },
        "owner/other#7": { title: "Cross-repo child", body: "Body of other 7." },
        "owner/repo#33": { title: "Mentioned sibling", body: "Body of 33." },
        "owner/repo#34": { title: "Downstream work", body: "Body of 34." },
        "owner/repo#40": { title: "Two hops away", body: "Body of 40." },
        "owner/repo#41": { title: "Child of a linked ticket", body: "Body of 41." },
      },
      pullRequests: { "owner/repo#45": { title: "Implement ticket context", body: "Body of PR 45." } },
    },
  };
}

function githubFixtureWith(ticketFields, otherIssues = {}, githubOverrides = {}) {
  return {
    github: {
      repository: "owner/repo",
      issues: { "owner/repo#27": { title: "Fetch ticket context", body: "Plain body.", ...ticketFields }, ...otherIssues },
      pullRequests: {},
      ...githubOverrides,
    },
  };
}

async function fetchGithubTicket(fixture, ticketReference = "27") {
  const { projectTracker, trackerTicketMarkdown, issueExtrasMarkdown } = await import(trackerModulePath);
  const fakeClis = installFakeTrackerClis(fixture);
  try {
    const repositoryDirectory = trackerRepository("github");
    const { result: trackerTicket, capturedLines } = await captureConsoleLines(() =>
      projectTracker(repositoryDirectory).fetchTicket(ticketReference),
    );
    // Read lazily: a test about issue.md alone fails on its own behavior, not on the extras export.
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

// Each call reduced to the issue it reads: `issue view` by its positional reference, `gh api` by path.
function callsReadingIssue(calls, issueNumber, repository = "owner/repo") {
  return calls.filter(({ cli, args }) => {
    if (cli !== "gh") return false;
    if (args[0] === "api")
      return new RegExp(`repos/(${repository}|\\{owner\\}/\\{repo\\})/issues/${issueNumber}(/|$|\\?|\\s)`).test(args.join(" "));
    if (args[0] !== "issue" || args[1] !== "view") return false;
    const reference = args
      .slice(2)
      .find((argument, index, rest) => !argument.startsWith("-") && !["-R", "--repo", "--json"].includes(rest[index - 1]));
    return reference === String(issueNumber) || reference === `#${issueNumber}` || reference === issueUrl(`${repository}#${issueNumber}`);
  });
}

function linkedLineFor(linkedSection, url) {
  const matchingLines = linkedSection.split("\n").filter((line) => line.includes(url));
  assert.equal(matchingLines.length, 1, `exactly one linked line for ${url}:\n${linkedSection}`);
  return matchingLines[0];
}

test("github: comments are recorded oldest first, each with author, timestamp and body (AC1, AC11)", async () => {
  const { issueText } = await fetchGithubTicket(richGithubFixture());
  const commentsSection = markdownSection(issueText, "Comments");
  assert.ok(commentsSection, `no ## Comments section:\n${issueText}`);
  const expectedComments = [
    ["ana", /2026-11-01.?10:00/, "First comment: see https://docs.example.org/api."],
    ["ben", /2026-11-02.?11:30/, "Second comment, also touches #32."],
    ["cleo", /2026-11-03.?08:15/, "Third comment: https://example.com/design is final."],
  ];
  let previousBodyEnd = 0;
  for (const [author, timestampPattern, body] of expectedComments) {
    const bodyIndex = commentsSection.indexOf(body);
    assert.ok(bodyIndex >= previousBodyEnd, `comment "${body}" missing or out of order:\n${commentsSection}`);
    const commentEntry = commentsSection.slice(previousBodyEnd, bodyIndex + body.length);
    assert.ok(commentEntry.includes(author), `author ${author} not in its entry:\n${commentEntry}`);
    assert.match(commentEntry, timestampPattern);
    previousBodyEnd = bodyIndex + body.length;
  }
});

test("github: the parent issue is recorded with reference, URL, title and body (AC3, AC11)", async () => {
  const { issueText } = await fetchGithubTicket(richGithubFixture());
  const parentSection = markdownSection(issueText, "Parent");
  assert.ok(parentSection, `no ## Parent section:\n${issueText}`);
  assert.match(parentSection, /#10\b/);
  assert.ok(parentSection.includes("https://github.com/owner/repo/issues/10"));
  assert.ok(parentSection.includes("Ticket context epic"));
  assert.ok(parentSection.includes("Parent body: the epic goal."));
});

test("github: sub-issues, blocked-by, blocking, closing PRs and mentions each get one line in issue.md and one full entry in issue-extras.md (AC5, AC11)", async () => {
  const fetched = await fetchGithubTicket(richGithubFixture());
  const { issueText } = fetched;
  const linkedSection = markdownSection(issueText, "Linked tickets");
  assert.ok(linkedSection, `no ## Linked tickets section:\n${issueText}`);
  const expectedLinkedTickets = [
    { relation: "child", reference: "#32", title: "Child task", url: issueUrl("owner/repo#32"), body: "Body of 32." },
    { relation: "child", reference: "owner/other#7", title: "Cross-repo child", url: issueUrl("owner/other#7"), body: "Body of other 7." },
    {
      relation: "blocked by",
      reference: "#31",
      title: "Blocking prerequisite",
      url: issueUrl("owner/repo#31"),
      body: "Body of 31, which mentions #40.",
    },
    { relation: "blocking", reference: "#34", title: "Downstream work", url: issueUrl("owner/repo#34"), body: "Body of 34." },
    {
      relation: "closed by",
      reference: "#45",
      title: "Implement ticket context",
      url: "https://github.com/owner/repo/pull/45",
      body: "Body of PR 45.",
    },
    { relation: "mentioned", reference: "#33", title: "Mentioned sibling", url: issueUrl("owner/repo#33"), body: "Body of 33." },
  ];
  const extrasText = fetched.extrasText;
  assert.equal(typeof extrasText, "string", "issue-extras.md content expected");
  for (const linkedTicket of expectedLinkedTickets) {
    const linkedLine = linkedLineFor(linkedSection, linkedTicket.url);
    assert.ok(linkedLine.includes(linkedTicket.relation), `relation "${linkedTicket.relation}" missing: ${linkedLine}`);
    assert.ok(linkedLine.includes(linkedTicket.reference), `reference ${linkedTicket.reference} missing: ${linkedLine}`);
    assert.ok(linkedLine.includes(linkedTicket.title), `title missing: ${linkedLine}`);
    assert.equal(countOccurrences(issueText, linkedTicket.body), 0, `a linked body belongs in issue-extras.md only: ${linkedTicket.body}`);
    assert.equal(countOccurrences(extrasText, linkedTicket.body), 1, `body once in issue-extras.md: ${linkedTicket.body}`);
    assert.ok(
      extrasText.includes(linkedTicket.url) && extrasText.includes(linkedTicket.title) && extrasText.includes(linkedTicket.reference),
    );
  }
  // #32 is both a sub-issue and mentioned in a comment: child wins; #10 is the parent, never a linked line.
  assert.ok(linkedLineFor(linkedSection, issueUrl("owner/repo#32")).includes("child"));
  assert.ok(!linkedSection.includes(issueUrl("owner/repo#10")), "the parent is not repeated as a linked ticket");
  assert.ok(!linkedSection.includes(issueUrl("owner/repo#27")), "the ticket never links itself");
});

test("github: linked and child tickets are one hop — their comments, links, children and mentions are never fetched (AC6)", async () => {
  const fetched = await fetchGithubTicket(richGithubFixture());
  const { issueText, calls } = fetched;
  assert.ok(callsReadingIssue(calls, 31).length >= 1, "#31 itself is fetched");
  assert.deepEqual(callsReadingIssue(calls, 40), [], "#40 is mentioned only by a linked ticket");
  assert.deepEqual(callsReadingIssue(calls, 41), [], "#41 is a child of a linked ticket");
  for (const { args } of callsReadingIssue(calls, 31)) {
    if (args[0] === "api") {
      assert.match(args.join(" "), /issues\/31(\?|$|\s)/, `only #31's own record may be read: ${args.join(" ")}`);
    } else {
      const jsonFields = args[args.indexOf("--json") + 1].split(",");
      for (const field of jsonFields) assert.ok(["number", "title", "body", "url", "state"].includes(field), `#31 read with ${field}`);
    }
  }
  const extrasText = fetched.extrasText;
  assert.ok(extrasText?.includes("Body of 31, which mentions #40."));
  assert.ok(!issueText.includes("Comment on 31") && !extrasText.includes("Comment on 31"));
});

test("github: URLs from the body and comments are recorded once each under Remote links, and none is requested (AC7)", async () => {
  const { issueText, calls } = await fetchGithubTicket(richGithubFixture());
  const remoteLinksSection = markdownSection(issueText, "Remote links");
  assert.ok(remoteLinksSection, `no ## Remote links section:\n${issueText}`);
  assert.equal(countOccurrences(remoteLinksSection, "https://example.com/design"), 1, remoteLinksSection);
  assert.equal(countOccurrences(remoteLinksSection, "https://docs.example.org/api"), 1, remoteLinksSection);
  assert.ok(!remoteLinksSection.includes("https://docs.example.org/api."), "sentence punctuation is not part of the URL");
  assert.ok(!remoteLinksSection.includes("https://example.com/design)"), "a markdown link's closing parenthesis is not part of the URL");
  const urlRequests = calls.filter(({ args }) => args.some((argument) => /example\.(com|org)/.test(argument)));
  assert.deepEqual(urlRequests, [], "a recorded URL is never requested");
});

test("github: an enriched issue.md keeps its header, names issue-extras.md, and orders body, parent, linked, remote links, comments; the task pointer is unchanged (AC6b, AC10, R6)", async () => {
  const { issueTaskDescription } = await import(trackerModulePath);
  const { trackerTicket, issueText } = await fetchGithubTicket(richGithubFixture());
  assert.ok(
    issueText.startsWith(
      "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\nExtras: issue-extras.md\n",
    ),
    issueText.slice(0, 300),
  );
  const sectionIndexes = ["Fetch everything around the ticket.", "## Parent", "## Linked tickets", "## Remote links", "## Comments"].map(
    (marker) => issueText.indexOf(marker),
  );
  assert.ok(
    sectionIndexes.every((sectionIndex) => sectionIndex !== -1),
    `a section is missing: ${sectionIndexes}`,
  );
  assert.deepEqual(
    [...sectionIndexes].sort((left, right) => left - right),
    sectionIndexes,
    "body, parent, linked, remote links, comments in that order",
  );
  assert.equal(
    issueTaskDescription(trackerTicket, ""),
    "Implement github ticket #27: Fetch ticket context. The full ticket text is in the spec directory's issue.md.",
  );
});

test("github: a ticket with comments but no linked or child ticket writes no issue-extras.md and names none (AC6b, AC4)", async () => {
  const { issueText, extrasText } = await fetchGithubTicket(
    githubFixtureWith({ comments: [{ id: 1, author: "ana", createdAt: "2026-11-01T10:00:00Z", body: "Only a comment." }] }),
  );
  assert.ok(issueText.includes("Only a comment."));
  assert.equal(extrasText, undefined);
  assert.ok(!issueText.includes("issue-extras.md"));
  assert.equal(markdownSection(issueText, "Parent"), undefined, "no parent, no parent section");
});

test("github: a ticket with a parent but no comments has no comment section and no error (AC2)", async () => {
  const { issueText, capturedLines } = await fetchGithubTicket(
    githubFixtureWith({ parent: "owner/repo#10" }, { "owner/repo#10": { title: "Ticket context epic", body: "Parent body." } }),
  );
  assert.ok(markdownSection(issueText, "Parent")?.includes("Parent body."));
  assert.equal(markdownSection(issueText, "Comments"), undefined);
  assert.deepEqual(failureLines(capturedLines), []);
});

test("github: a ticket with no extra context renders today's issue.md byte for byte and no issue-extras.md (R6, AC9)", async () => {
  const { issueText, extrasText, capturedLines } = await fetchGithubTicket(githubFixtureWith({}));
  assert.equal(
    issueText,
    "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\n\nPlain body.\n",
  );
  assert.equal(extrasText, undefined);
  assert.deepEqual(failureLines(capturedLines), []);
});

test("github: mentioned tickets 3 over the cap are recorded in full up to it and all by reference, stating 3 omitted (AC8c)", async () => {
  const mentionedNumbers = Array.from({ length: maximumFullLinkedTickets + 3 }, (_, index) => 101 + index);
  const mentionedIssues = Object.fromEntries(
    mentionedNumbers.map((number) => [`owner/repo#${number}`, { title: `Mentioned ${number}`, body: `Body of mention ${number}.` }]),
  );
  const fetched = await fetchGithubTicket(
    githubFixtureWith({ body: `Related: ${mentionedNumbers.map((number) => `#${number}`).join(" ")}` }, mentionedIssues),
  );
  const linkedSection = markdownSection(fetched.issueText, "Linked tickets");
  assert.ok(linkedSection, fetched.issueText);
  for (const number of mentionedNumbers) assert.match(linkedSection, new RegExp(`#${number}\\b`));
  assert.match(linkedSection, /\b3\b[^\n]*omitted|omitted[^\n]*\b3\b/);
  const fullBodies = mentionedNumbers.filter((number) => fetched.extrasText?.includes(`Body of mention ${number}.`));
  assert.equal(fullBodies.length, maximumFullLinkedTickets, `full entries: ${fullBodies}`);
});

test("github: the child omitted count comes from the tracker's total, not the page it returned (AC8c, R5a)", async () => {
  const childNumbers = Array.from({ length: maximumFullChildTickets + 1 }, (_, index) => 201 + index);
  const childIssues = Object.fromEntries(
    childNumbers.map((number) => [`owner/repo#${number}`, { title: `Child ${number}`, body: `Body of child ${number}.` }]),
  );
  const fetched = await fetchGithubTicket(
    githubFixtureWith(
      { subIssues: childNumbers.map((number) => `owner/repo#${number}`), subIssuesTotal: maximumFullChildTickets + 3 },
      childIssues,
    ),
  );
  const linkedSection = markdownSection(fetched.issueText, "Linked tickets");
  assert.ok(linkedSection, fetched.issueText);
  assert.match(linkedSection, /\b3\b[^\n]*omitted|omitted[^\n]*\b3\b/);
  assert.equal(childNumbers.filter((number) => fetched.extrasText?.includes(`Body of child ${number}.`)).length, maximumFullChildTickets);
});

test("github: comments 10 over the cap keep the newest up to it, oldest first, with 10 earlier comments omitted (AC8d)", async () => {
  const comments = Array.from({ length: maximumRecordedComments + 10 }, (_, index) => ({
    id: index + 1,
    author: "ana",
    createdAt: new Date(Date.UTC(2026, 9, 1) + index * 3600_000).toISOString(),
    body: `comment body c${String(index + 1).padStart(3, "0")}`,
  }));
  const { issueText } = await fetchGithubTicket(githubFixtureWith({ comments }));
  const commentsSection = markdownSection(issueText, "Comments");
  assert.ok(commentsSection, issueText);
  for (let commentNumber = 1; commentNumber <= 10; commentNumber++) {
    assert.ok(
      !commentsSection.includes(`c${String(commentNumber).padStart(3, "0")}`),
      `comment ${commentNumber} is older than the newest ${maximumRecordedComments}`,
    );
  }
  const keptPositions = Array.from({ length: maximumRecordedComments }, (_, index) =>
    commentsSection.indexOf(`c${String(index + 11).padStart(3, "0")}`),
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

test("github: a body or comment over the text cap is cut at it with a marker naming its URL (AC8d)", async () => {
  const { issueText } = await fetchGithubTicket(
    githubFixtureWith({
      body: "A".repeat(maximumRecordedTextCharacters) + "B".repeat(5000),
      comments: [
        { id: 1, author: "ana", createdAt: "2026-11-01T10:00:00Z", body: "C".repeat(maximumRecordedTextCharacters) + "D".repeat(2000) },
      ],
    }),
  );
  assert.ok(issueText.includes("A".repeat(maximumRecordedTextCharacters)) && !issueText.includes("BBBBB"));
  assert.ok(
    issueText.includes(truncationMarker("https://github.com/owner/repo/issues/27")),
    issueText.slice(maximumRecordedTextCharacters, maximumRecordedTextCharacters + 400),
  );
  assert.ok(issueText.includes("C".repeat(maximumRecordedTextCharacters)) && !issueText.includes("DDDDD"));
  assert.ok(issueText.includes(truncationMarker("https://github.com/owner/repo/issues/27#issuecomment-1")));
});

test("github: a linked ticket that keeps failing prints one failure line naming it, is retried, and the other parts are recorded (AC8)", async () => {
  const fixture = richGithubFixture();
  fixture.failures = [{ cli: "gh", target: "^(issue:owner/repo#31|api:repos/owner/repo/issues/31)$", times: -1, kind: "error" }];
  const fetched = await fetchGithubTicket(fixture);
  const { issueText, capturedLines, calls } = fetched;
  const printedFailures = failureLines(capturedLines);
  assert.equal(printedFailures.length, 1, capturedLines.join("\n"));
  assert.match(printedFailures[0], /#31/);
  assert.ok(callsReadingIssue(calls, 31).length >= 2, "the failing read was retried");
  assert.ok(markdownSection(issueText, "Comments")?.includes("First comment"));
  assert.ok(markdownSection(issueText, "Parent")?.includes("Parent body: the epic goal."));
  const extrasText = fetched.extrasText;
  assert.ok(extrasText?.includes("Body of 32.") && !extrasText.includes("Body of 31"));
});

test("github: a linked-ticket read failing once then succeeding is recorded with no failure line (AC8a)", async () => {
  const fixture = richGithubFixture();
  fixture.failures = [{ cli: "gh", target: "^(issue:owner/repo#31|api:repos/owner/repo/issues/31)$", times: 1, kind: "error" }];
  const fetched = await fetchGithubTicket(fixture);
  assert.ok(callsReadingIssue(fetched.calls, 31).length >= 2, "the failed read was retried");
  assert.deepEqual(failureLines(fetched.capturedLines), []);
  assert.ok(fetched.extrasText?.includes("Body of 31, which mentions #40."));
});

test("github: the ticket's own read failing once then succeeding is retried, not fatal (R5)", async () => {
  const fixture = githubFixtureWith({});
  fixture.failures = [{ cli: "gh", target: "^issue:owner/repo#27$", times: 1, kind: "error" }];
  const { trackerTicket } = await fetchGithubTicket(fixture);
  assert.equal(trackerTicket.title, "Fetch ticket context");
});

test("github: an interrupted linked-ticket read is never retried and propagates as a run interruption (AC8b)", async () => {
  const { projectTracker } = await import(trackerModulePath);
  const fixture = richGithubFixture();
  fixture.failures = [{ cli: "gh", target: "^(issue:owner/repo#31|api:repos/owner/repo/issues/31)$", times: -1, kind: "interrupt" }];
  const fakeClis = installFakeTrackerClis(fixture);
  try {
    const repositoryDirectory = trackerRepository("github");
    await assert.rejects(
      captureConsoleLines(() => projectTracker(repositoryDirectory).fetchTicket("27")),
      (error) => error.name === "RunInterruptedError" && error.signal === "SIGINT",
    );
    assert.equal(callsReadingIssue(fakeClis.calls(), 31).length, 1);
  } finally {
    fakeClis.restore();
  }
});

test("github: an interrupted read of the ticket itself is never retried and propagates as a run interruption (AC8b)", async () => {
  const { projectTracker } = await import(trackerModulePath);
  const fixture = githubFixtureWith({});
  fixture.failures = [{ cli: "gh", target: "^issue:owner/repo#27$", times: -1, kind: "interrupt" }];
  const fakeClis = installFakeTrackerClis(fixture);
  try {
    const repositoryDirectory = trackerRepository("github");
    await assert.rejects(
      captureConsoleLines(() => projectTracker(repositoryDirectory).fetchTicket("27")),
      (error) => error.name === "RunInterruptedError" && error.signal === "SIGINT",
    );
    assert.equal(callsReadingIssue(fakeClis.calls(), 27).length, 1);
  } finally {
    fakeClis.restore();
  }
});

test("github: a gh release that rejects parent, subIssues, blockedBy and blocking still records comments, closing PRs and mentions; only the rejected parts print a failure line (AC8e)", async () => {
  const fixture = richGithubFixture();
  fixture.github.unsupportedJsonFields = ["parent", "subIssues", "subIssuesSummary", "blockedBy", "blocking", "issueType"];
  const { issueText, capturedLines } = await fetchGithubTicket(fixture);
  assert.ok(markdownSection(issueText, "Comments")?.includes("First comment"), issueText);
  const linkedSection = markdownSection(issueText, "Linked tickets") ?? "";
  assert.ok(linkedLineFor(linkedSection, "https://github.com/owner/repo/pull/45").includes("closed by"));
  assert.ok(linkedLineFor(linkedSection, issueUrl("owner/repo#33")).includes("mentioned"));
  const printedFailures = failureLines(capturedLines);
  for (const rejectedPartPattern of [/parent/i, /child|sub-issue/i, /blocked/i, /blocking/i]) {
    const namingLines = printedFailures.filter((failureLine) => rejectedPartPattern.test(failureLine));
    assert.equal(namingLines.length, 1, `one failure line for ${rejectedPartPattern}:\n${printedFailures.join("\n")}`);
  }
  for (const failureLine of printedFailures) {
    assert.match(failureLine, /parent|child|sub-issue|blocked|blocking/i);
    assert.doesNotMatch(failureLine, /comment|closed|mention/i);
  }
});

test("github: a ticket with no extra context but a body over the text cap is still cut at it with the marker (R5a over R6)", async () => {
  const fetched = await fetchGithubTicket(githubFixtureWith({ body: "A".repeat(maximumRecordedTextCharacters) + "B".repeat(5000) }));
  assert.ok(
    fetched.issueText.startsWith(
      "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\n\n",
    ),
  );
  assert.ok(
    fetched.issueText.includes("A".repeat(maximumRecordedTextCharacters)) && !fetched.issueText.includes("BBBBB"),
    "cut at the cap",
  );
  assert.ok(fetched.issueText.includes(truncationMarker("https://github.com/owner/repo/issues/27")));
  assert.equal(fetched.extrasText, undefined);
});
