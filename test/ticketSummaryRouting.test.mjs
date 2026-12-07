import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// specs/0031 AC5b: the router rates issue-summary.md when present, under a `Ticket summary:`
// label, else issue.md (then issue-extras.md, owner 2026-12-07) under its 20000-char head. Every rating names its file (`ratedFileName`,
// a `Rated file:` line after the given level); null and no line when no file was rated (owner, 2026-12-07).
const pipelineModulePath = "../dist/pipeline.js";
const routerInputModulePath = "../dist/routerInput.js";
const runLogModulePath = "../dist/runLog.js";

const taskText = "Implement github ticket #27: Fetch ticket context. The full ticket text is in the spec directory's issue.md.";
const issueText = "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\n\nLong body.\n";
const summaryText = "## Goal\n\nCap remote links at 20 and summarize the ticket.\n";

function specDirectoryWith(files) {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-routing-"));
  for (const [fileName, content] of Object.entries(files)) writeFileSync(join(specDirectory, fileName), content);
  return specDirectory;
}

async function routeWithStub(routerInput, specDirectory) {
  const { resolveComplexityTier } = await import(pipelineModulePath);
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

test("without issue-summary.md the router rates issue.md's 20000-char head under `Ticket:` and records issue.md as the rated file (AC5b)", async () => {
  const { routerInputForRun, renderRouterPrompt, routerTicketCharacterCap } = await import(routerInputModulePath);
  const { runLogRouting } = await import(runLogModulePath);
  const longIssueText = issueText + "x".repeat(25000);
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
  const extrasText = "# Linked and child tickets of #27\n\n## child #32 — Child task\n\nURL: https://github.com/owner/repo/issues/32\n\nBody of 32.\n";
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

test("the 20000-char head keeps issue.md first when the record is longer, as after a failed summary (owner, 2026-12-07)", async () => {
  const { routerInputForRun, routerTicketCharacterCap } = await import(routerInputModulePath);
  const longIssueText = issueText + "x".repeat(25000);
  const specDirectory = specDirectoryWith({ "issue.md": longIssueText, "issue-extras.md": "# Linked and child tickets of #27\n" });
  assert.equal(routerInputForRun(taskText, specDirectory).ticketMarkdown, longIssueText.slice(0, routerTicketCharacterCap));
});

test("a level-1, pinned or recorded decision rated no file: ratedFileName is null and complexity.md has no Rated file line (AC5b, AC1c)", async () => {
  const { resolveComplexityTier } = await import(pipelineModulePath);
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
  const pinnedDecision = await resolveComplexityTier(routerInputForRun(taskText, pinnedDirectory), pinnedDirectory, pinnedDirectory, [], "deep", routerMustNotRun);
  assert.deepEqual(pinnedDecision, { complexityTier: "deep", source: "pinned", givenContextLevel: null, ratedFileName: null, selfReport: null });
  assert.equal(readFileSync(join(pinnedDirectory, "complexity.md"), "utf8"), "COMPLEXITY: deep\n");
  const recordedDecision = await resolveComplexityTier(routerInputForRun(taskText, pinnedDirectory), pinnedDirectory, pinnedDirectory, [], undefined, routerMustNotRun);
  assert.equal(recordedDecision.source, "recorded");
  assert.strictEqual(runLogRouting(recordedDecision).ratedFileName, null);
});
