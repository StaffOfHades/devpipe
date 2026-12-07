import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// specs/0031 AC5b: the router rates issue-summary.md when present, under a `Ticket summary:`
// label, else issue.md's 20000-char head as today. Every rating names its file (`ratedFileName`,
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

test("with issue-summary.md present the router rates it under a `Ticket summary:` label, not issue.md (AC5b)", { todo: true }, async () => {
  const { routerInputForRun, renderRouterPrompt } = await import(routerInputModulePath);
  const specDirectory = specDirectoryWith({ "issue.md": issueText, "issue-summary.md": summaryText });
  const routerInput = routerInputForRun(taskText, specDirectory);
  assert.equal(routerInput.ticketMarkdown, summaryText);
  assert.equal(routerInput.givenContextLevel, 2);
  assert.equal(routerInput.ratedFileName, "issue-summary.md");
  assert.equal(renderRouterPrompt(routerInput), `Task: ${taskText}\n\nTicket summary:\n${summaryText}`);
});

test("a summary rating names issue-summary.md in complexity.md, the routing decision and the run log (AC5b)", { todo: true }, async () => {
  const { routerInputForRun } = await import(routerInputModulePath);
  const { runLogRouting } = await import(runLogModulePath);
  const specDirectory = specDirectoryWith({ "issue.md": issueText, "issue-summary.md": summaryText });
  const { routingDecision, capturedPrompt } = await routeWithStub(routerInputForRun(taskText, specDirectory), specDirectory);
  assert.ok(capturedPrompt.includes(`Ticket summary:\n${summaryText}`), capturedPrompt);
  assert.equal(routingDecision.ratedFileName, "issue-summary.md");
  const complexityRecordLines = readFileSync(join(specDirectory, "complexity.md"), "utf8").split("\n");
  assert.equal(complexityRecordLines[0], "COMPLEXITY: standard");
  assert.ok(complexityRecordLines.includes("Rated file: issue-summary.md"), complexityRecordLines.join("\n"));
  assert.equal(runLogRouting(routingDecision).ratedFileName, "issue-summary.md");
});

test("without issue-summary.md the router rates issue.md's 20000-char head under `Ticket:`, with no rated-file record (AC5b)", { todo: true }, async () => {
  const { routerInputForRun, renderRouterPrompt, routerTicketCharacterCap } = await import(routerInputModulePath);
  const { runLogRouting } = await import(runLogModulePath);
  const longIssueText = issueText + "x".repeat(25000);
  const specDirectory = specDirectoryWith({ "issue.md": longIssueText });
  const routerInput = routerInputForRun(taskText, specDirectory);
  assert.equal(renderRouterPrompt(routerInput), `Task: ${taskText}\n\nTicket:\n${longIssueText.slice(0, routerTicketCharacterCap)}`);
  assert.ok(!("ratedFileName" in routerInput), "an issue.md rating is today's input, unchanged");
  const { routingDecision } = await routeWithStub(routerInput, specDirectory);
  assert.ok(!readFileSync(join(specDirectory, "complexity.md"), "utf8").includes("Rated file:"));
  assert.ok(!("ratedFileName" in runLogRouting(routingDecision)));
  // The summary seam must exist for this to be the fallback path, not today's only path.
  const withSummary = routerInputForRun(taskText, specDirectoryWith({ "issue.md": longIssueText, "issue-summary.md": summaryText }));
  assert.equal(withSummary.ratedFileName, "issue-summary.md");
});
