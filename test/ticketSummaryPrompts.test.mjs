import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// specs/0031: wording guards only — what the prompts make a model do is the eval harness's job (AC8).
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const promptText = (promptFileName) => readFileSync(join(repositoryRoot, "prompts", promptFileName), "utf8");

test("the summary's system prompt lives in prompts/issue-summary.md and defines its section template and the 66% limit (AC2, AC4c)", { todo: true }, () => {
  assert.ok(existsSync(join(repositoryRoot, "prompts", "issue-summary.md")), "prompts/issue-summary.md exists");
  const summaryPrompt = promptText("issue-summary.md").toLowerCase();
  for (const sectionName of ["goal", "decisions", "constraints", "open questions"]) {
    assert.ok(summaryPrompt.includes(sectionName), `the template names a ${sectionName} section`);
  }
  assert.ok(summaryPrompt.includes("66%"), "the prompt states the length limit");
});

test("plan's prompt reads issue-summary.md first when present and names issue.md and issue-extras.md as the record that wins (AC5)", { todo: true }, () => {
  const planPrompt = promptText("plan.md");
  for (const fileName of ["issue-summary.md", "issue.md", "issue-extras.md"]) {
    assert.ok(planPrompt.includes(fileName), `prompts/plan.md names ${fileName}`);
  }
});

test("the router's prompt tells it a `Ticket summary:` input is a condensed ticket to rate (solution hybrid)", { todo: true }, () => {
  assert.ok(promptText("router.md").includes("Ticket summary"), "prompts/router.md names the Ticket summary input");
});
