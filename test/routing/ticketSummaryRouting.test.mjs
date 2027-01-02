import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// specs/0031 AC5b: the router rates issue-summary.md when present, under a `Ticket summary:`
// label, else issue.md (then issue-extras.md, owner 2026-12-07) under its capped head (routerTicketCharacterCap). Every rating names its file (`ratedFileName`,
// a `Rated file:` line after the given level); null and no line when no file was rated (owner, 2026-12-07).
const tierResolutionModulePath = "../../dist/routing/tierResolution.js";
const routerInputModulePath = "../../dist/routing/routerInput.js";
const runLogModulePath = "../../dist/run/runLog.js";

const taskText = "Implement github ticket #27: Fetch ticket context. The full ticket text is in the spec directory's issue.md.";
const issueText = "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\n\nLong body.\n";
const summaryText = "## Goal\n\nCap remote links at 20 and summarize the ticket.\n";

function specDirectoryWith(files) {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-routing-"));
  for (const [fileName, content] of Object.entries(files)) writeFileSync(join(specDirectory, fileName), content);
  return specDirectory;
}

async function routeWithStub(routerInput, specDirectory) {
  const { resolveComplexityTier } = await import(tierResolutionModulePath);
  const { renderRouterPrompt } = await import(routerInputModulePath);
  let capturedPrompt;
  const stubClassifier = async (receivedInput) => {
    capturedPrompt = renderRouterPrompt(receivedInput);
    return {
      complexityTier: "standard",
      costUsd: 0,
      durationMs: 1,
      selfReport: { judgedContextLevel: 2, contextSufficiency: "enough", contextWhy: "the summary sufficed" },
    };
  };
  const routingDecision = await resolveComplexityTier(routerInput, specDirectory, specDirectory, [], undefined, stubClassifier);
  return { routingDecision, capturedPrompt };
}

test("with issue-summary.md present the router rates it under a `Ticket summary:` label, not issue.md (AC5b)", async () => {
  const { routerInputForRun, renderRouterPrompt } = await import(routerInputModulePath);
  const specDirectory = specDirectoryWith({ "issue.md": issueText, "issue-summary.md": summaryText });
  const routerInput = routerInputForRun(taskText, specDirectory);
  assert.equal(routerInput.ticketMarkdown, summaryText);
  assert.equal(routerInput.givenContextLevel, 2);
  assert.equal(routerInput.ratedFileName, "issue-summary.md");
  assert.equal(renderRouterPrompt(routerInput), `Task: ${taskText}\n\nTicket summary:\n${summaryText}`);
});

test("a summary rating names issue-summary.md in complexity.md, the routing decision and the run log (AC5b)", async () => {
  const { routerInputForRun } = await import(routerInputModulePath);
  const { runLogRouting } = await import(runLogModulePath);
  const specDirectory = specDirectoryWith({ "issue.md": issueText, "issue-summary.md": summaryText });
  const { routingDecision, capturedPrompt } = await routeWithStub(routerInputForRun(taskText, specDirectory), specDirectory);
  assert.ok(capturedPrompt.includes(`Ticket summary:\n${summaryText}`), capturedPrompt);
  assert.equal(routingDecision.ratedFileName, "issue-summary.md");
  assert.equal(
    readFileSync(join(specDirectory, "complexity.md"), "utf8"),
    "COMPLEXITY: standard\nGiven context level: 2\nRated file: issue-summary.md\n" +
      "Judged context level: 2 — the summary sufficed\nContext sufficiency: enough\n",
  );
  assert.deepEqual(runLogRouting(routingDecision), {
    source: "routed",
    givenContextLevel: 2,
    ratedFileName: "issue-summary.md",
    judgedContextLevel: 2,
    contextSufficiency: "enough",
    contextWhy: "the summary sufficed",
  });
});

test("without issue-summary.md the router rates issue.md's capped head under `Ticket:` and records issue.md as the rated file (AC5b)", async () => {
  const { routerInputForRun, renderRouterPrompt, routerTicketCharacterCap } = await import(routerInputModulePath);
  const { runLogRouting } = await import(runLogModulePath);
  const longIssueText = issueText + "x".repeat(routerTicketCharacterCap + 5000);
  const specDirectory = specDirectoryWith({ "issue.md": longIssueText });
  const routerInput = routerInputForRun(taskText, specDirectory);
  assert.equal(renderRouterPrompt(routerInput), `Task: ${taskText}\n\nTicket:\n${longIssueText.slice(0, routerTicketCharacterCap)}`);
  assert.equal(routerInput.ratedFileName, "issue.md");
  const { routingDecision } = await routeWithStub(routerInput, specDirectory);
  assert.equal(routingDecision.ratedFileName, "issue.md");
  assert.match(readFileSync(join(specDirectory, "complexity.md"), "utf8"), /^Given context level: 2\nRated file: issue\.md\n/m);
  assert.equal(runLogRouting(routingDecision).ratedFileName, "issue.md");
});

test("without issue-summary.md the router rates issue.md followed by issue-extras.md under `Ticket:`, and names both as the rated file (owner, 2026-12-07)", async () => {
  const { routerInputForRun, renderRouterPrompt } = await import(routerInputModulePath);
  const extrasText =
    "# Linked and child tickets of #27\n\n## child #32 — Child task\n\nURL: https://github.com/owner/repo/issues/32\n\nBody of 32.\n";
  const specDirectory = specDirectoryWith({ "issue.md": issueText, "issue-extras.md": extrasText });
  const routerInput = routerInputForRun(taskText, specDirectory);
  assert.equal(renderRouterPrompt(routerInput), `Task: ${taskText}\n\nTicket:\n${issueText.trimEnd()}\n\n${extrasText}`);
  assert.equal(routerInput.ratedFileName, "issue.md + issue-extras.md");
  const { routingDecision } = await routeWithStub(routerInput, specDirectory);
  assert.match(readFileSync(join(specDirectory, "complexity.md"), "utf8"), /^Rated file: issue\.md \+ issue-extras\.md\n/m);
  assert.equal(routingDecision.ratedFileName, "issue.md + issue-extras.md");

  const blankExtrasDirectory = specDirectoryWith({ "issue.md": issueText, "issue-extras.md": "  \n" });
  assert.equal(routerInputForRun(taskText, blankExtrasDirectory).ratedFileName, "issue.md", "blank extras add nothing");
  const summaryDirectory = specDirectoryWith({ "issue.md": issueText, "issue-extras.md": extrasText, "issue-summary.md": summaryText });
  assert.equal(routerInputForRun(taskText, summaryDirectory).ticketMarkdown, summaryText, "a summary still replaces both files");
});

test("the router reads only issue-extras.md's child sections: a linked ticket's body is left out, and extras without a child add nothing (owner, 2026-12-07)", async () => {
  const { routerInputForRun } = await import(routerInputModulePath);
  const titleLine = "# Linked and child tickets of #27\n";
  const childSection = (number) =>
    `\n## child #${number} — Child ${number}\n\nURL: https://github.com/owner/repo/issues/${number}\n\nBody of ${number}.\n`;
  const linkedSection = "\n## blocked by #40 — Prerequisite\n\nURL: https://github.com/owner/repo/issues/40\n\nLong prerequisite body.\n";
  const mixedDirectory = specDirectoryWith({
    "issue.md": issueText,
    "issue-extras.md": titleLine + childSection(32) + linkedSection + childSection(33),
  });
  const mixedInput = routerInputForRun(taskText, mixedDirectory);
  assert.equal(mixedInput.ticketMarkdown, `${issueText.trimEnd()}\n\n${titleLine}${childSection(32)}${childSection(33)}`);
  assert.equal(mixedInput.ratedFileName, "issue.md + issue-extras.md");
  const linkedOnlyDirectory = specDirectoryWith({ "issue.md": issueText, "issue-extras.md": titleLine + linkedSection });
  const linkedOnlyInput = routerInputForRun(taskText, linkedOnlyDirectory);
  assert.equal(linkedOnlyInput.ticketMarkdown, issueText);
  assert.equal(linkedOnlyInput.ratedFileName, "issue.md");
});

test("a `## child` line inside a body, without the blank line and URL line after it, stays part of its own section (owner, 2026-12-07)", async () => {
  const { childTicketSections } = await import("../../dist/tracker/tracker.js");
  const extrasText =
    "# Linked and child tickets of #27\n" +
    "\n## blocked by #40 — Prerequisite\n\nURL: https://github.com/owner/repo/issues/40\n\nNotes:\n## child of the old design\nmore notes\n";
  assert.equal(childTicketSections(extrasText), "");
});

test("a heading over a URL line inside a child's body does not cut the child short (review, 2026-12-10)", async () => {
  const { childTicketSections } = await import("../../dist/tracker/tracker.js");
  const extrasText =
    "# Linked and child tickets of #27\n" +
    "\n## child #32 — Docs\n\nURL: https://github.com/owner/repo/issues/32\n\nIntro.\n\n## References\n\nURL: https://wiki.example.com/x\n\nThe real work.\n";
  assert.equal(childTicketSections(extrasText), extrasText);
});

test("childTicketSections reads what issueExtrasMarkdown writes for every relation it renders (owner, 2026-12-07)", async () => {
  const { childTicketSections, issueExtrasMarkdown, childTicketRelation } = await import("../../dist/tracker/tracker.js");
  const fullTicket = (relation, reference, body) => ({
    relation,
    reference,
    title: `Title ${reference}`,
    url: `https://example.com/${reference}`,
    body,
  });
  const trackerTicket = {
    trackerType: "github",
    ticketReference: "#27",
    ticketContext: {
      fullTickets: [
        fullTicket("blocked by", "#40", "Linked body."),
        fullTicket(childTicketRelation, "#32", "Child body."),
        fullTicket(childTicketRelation, "#33", ""),
      ],
    },
  };
  const childText = childTicketSections(issueExtrasMarkdown(trackerTicket));
  assert.ok(childText.includes("Child body.") && childText.includes("#33"), childText);
  assert.ok(!childText.includes("Linked body.") && !childText.includes("#40"), childText);
});

test("the capped head keeps issue.md first when the record is longer, as after a failed summary (owner, 2026-12-07)", async () => {
  const { routerInputForRun, routerTicketCharacterCap } = await import(routerInputModulePath);
  const longIssueText = issueText + "x".repeat(routerTicketCharacterCap + 5000);
  const specDirectory = specDirectoryWith({ "issue.md": longIssueText, "issue-extras.md": "# Linked and child tickets of #27\n" });
  assert.equal(routerInputForRun(taskText, specDirectory).ticketMarkdown, longIssueText.slice(0, routerTicketCharacterCap));
});

test("a level-1, pinned or recorded decision rated no file: ratedFileName is null and complexity.md has no Rated file line (AC5b, AC1c)", async () => {
  const { resolveComplexityTier } = await import(tierResolutionModulePath);
  const { routerInputForRun, levelOneRouterInput, renderRouterPrompt } = await import(routerInputModulePath);
  const { runLogRouting } = await import(runLogModulePath);
  const levelOneDirectory = specDirectoryWith({});
  const levelOneInput = routerInputForRun(taskText, levelOneDirectory);
  assert.deepEqual(levelOneInput, levelOneRouterInput(taskText), "level-1 router input unchanged");
  assert.equal(renderRouterPrompt(levelOneInput), `Task: ${taskText}`);
  const { routingDecision: levelOneDecision } = await routeWithStub(levelOneInput, levelOneDirectory);
  assert.strictEqual(levelOneDecision.ratedFileName, null);
  assert.strictEqual(runLogRouting(levelOneDecision).ratedFileName, null);
  assert.ok(!readFileSync(join(levelOneDirectory, "complexity.md"), "utf8").includes("Rated file:"));

  const routerMustNotRun = async () => {
    throw new Error("router called");
  };
  const pinnedDirectory = specDirectoryWith({ "issue.md": issueText });
  const pinnedDecision = await resolveComplexityTier(
    routerInputForRun(taskText, pinnedDirectory),
    pinnedDirectory,
    pinnedDirectory,
    [],
    "deep",
    routerMustNotRun,
  );
  assert.deepEqual(pinnedDecision, {
    complexityTier: "deep",
    source: "pinned",
    givenContextLevel: null,
    ratedFileName: null,
    selfReport: null,
  });
  assert.equal(readFileSync(join(pinnedDirectory, "complexity.md"), "utf8"), "COMPLEXITY: deep\nSource: pinned\n");
  const recordedDecision = await resolveComplexityTier(
    routerInputForRun(taskText, pinnedDirectory),
    pinnedDirectory,
    pinnedDirectory,
    [],
    undefined,
    routerMustNotRun,
  );
  assert.equal(recordedDecision.source, "recorded");
  assert.strictEqual(runLogRouting(recordedDecision).ratedFileName, null);
});
