import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// specs/0031: wording guards only — what the prompts make a model do is the eval harness's job (AC8).
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const promptText = (promptFileName) => readFileSync(join(repositoryRoot, "prompts", promptFileName), "utf8");

test("the summary's system prompt lives in prompts/issue-summary.md and defines its section template and the percent limit (AC2, AC4c)", async () => {
  const { ticketSummaryPercentLimit } = await import("../../dist/routing/ticketSummary.js");
  assert.ok(existsSync(join(repositoryRoot, "prompts", "issue-summary.md")), "prompts/issue-summary.md exists");
  const summaryPrompt = promptText("issue-summary.md").toLowerCase();
  for (const sectionName of ["goal", "decisions", "constraints", "open questions"]) {
    assert.ok(summaryPrompt.includes(sectionName), `the template names a ${sectionName} section`);
  }
  assert.ok(summaryPrompt.includes(`${ticketSummaryPercentLimit}%`), "the prompt states the length limit");
});

test("the summary prompt names every section the shape check expects, in order, and the exact empty-section text (owner, 2026-12-07)", async () => {
  const { ticketSummarySectionHeadings, ticketSummaryEmptySectionText } = await import("../../dist/routing/ticketSummary.js");
  const summaryPrompt = promptText("issue-summary.md");
  const headingPositions = ticketSummarySectionHeadings.map((heading) => summaryPrompt.indexOf(`## ${heading} —`));
  assert.ok(headingPositions.every((position) => position >= 0), `every heading appears: ${headingPositions}`);
  assert.deepEqual([...headingPositions].sort((left, right) => left - right), headingPositions, "headings appear in order");
  assert.ok(summaryPrompt.includes(`"${ticketSummaryEmptySectionText}"`), "the prompt names the empty-section text");
});

test("plan's prompt skips issue-summary.md and reads issue.md and issue-extras.md (summary is the router's input only)", () => {
  const planPrompt = promptText("plan.md");
  assert.ok(planPrompt.includes("Skip issue-summary.md"), "prompts/plan.md tells plan to skip the summary");
  for (const fileName of ["issue.md", "issue-extras.md"]) {
    assert.ok(planPrompt.includes(fileName), `prompts/plan.md names ${fileName}`);
  }
});

test("the router's prompt tells it a `Ticket summary:` input is a condensed ticket to rate, and that child and linked tickets are context (solution hybrid; owner, 2026-12-07)", () => {
  assert.ok(promptText("router.md").includes("Ticket summary"), "prompts/router.md names the Ticket summary input");
  assert.ok(promptText("router.md").includes("Child tickets may follow"), "prompts/router.md names the child tickets that may follow the ticket");
});
