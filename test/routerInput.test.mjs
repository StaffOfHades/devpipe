import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveComplexityTier, resolveTaskDescription } from "../dist/pipeline.js";
import { parseComplexityAnswer, parseComplexityTier } from "../dist/router.js";
import {
  composeRouterInput,
  isRouterSelfReportComplete,
  levelOneRouterInput,
  parseRouterSelfReport,
  renderRouterPrompt,
  routerInputForRun,
  routerTicketCharacterCap,
} from "../dist/routerInput.js";
import { runLogRouting } from "../dist/runLog.js";
import { issueTaskDescription, trackerTicketMarkdown } from "../dist/tracker.js";

const ticket = (body) => ({
  trackerType: "github",
  ticketReference: "#25",
  url: "https://github.com/example/repo/issues/25",
  title: "Router rates the ticket",
  body,
});

function specDirectoryWithIssue(issueBody) {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-router-input-test-"));
  if (issueBody !== undefined) writeFileSync(join(specDirectory, "issue.md"), trackerTicketMarkdown(ticket(issueBody)));
  return specDirectory;
}

// Routes through resolveComplexityTier with a capturing stub: the rendered prompt is the
// exact text askRouter sends, so these tests see what the router sees at zero tokens.
async function routeCapturing(routerInput, specDirectory, answerText = "COMPLEXITY: standard") {
  let capturedInput;
  const capturingClassifier = async (receivedInput) => {
    capturedInput = receivedInput;
    return {
      complexityTier: parseComplexityTier(answerText),
      costUsd: 0,
      durationMs: 1,
      selfReport: parseRouterSelfReport(answerText),
    };
  };
  const routingDecision = await resolveComplexityTier(routerInput, specDirectory, specDirectory, [], undefined, capturingClassifier);
  return { routingDecision, routerPrompt: renderRouterPrompt(capturedInput) };
}

test("an --issue run's router text holds the issue.md content verbatim, with extra instructions (AC1, AC2, AC3)", async () => {
  const ticketBody = "Feed issue.md to the router.\nTouches pipeline, router, evals and the run log.";
  const specDirectory = specDirectoryWithIssue(ticketBody);
  const taskText = issueTaskDescription(ticket(ticketBody), "Keep signatures stable.");
  const { routingDecision, routerPrompt } = await routeCapturing(routerInputForRun(taskText, specDirectory), specDirectory);
  assert.ok(routerPrompt.includes(readFileSync(join(specDirectory, "issue.md"), "utf8")));
  assert.ok(routerPrompt.includes(ticketBody));
  assert.ok(routerPrompt.includes("Additional instructions: Keep signatures stable."));
  assert.equal(routingDecision.givenContextLevel, 2);
});

test("task.md of an --issue run holds the pointer sentence, never the ticket body (AC4)", () => {
  const specDirectory = specDirectoryWithIssue("A body that must stay out of task.md.");
  const pointerSentence = issueTaskDescription(ticket("A body that must stay out of task.md."), "");
  assert.equal(
    pointerSentence,
    "Implement github ticket #25: Router rates the ticket. The full ticket text is in the spec directory's issue.md.",
  );
  assert.equal(resolveTaskDescription(pointerSentence, specDirectory), pointerSentence);
  assert.equal(readFileSync(join(specDirectory, "task.md"), "utf8"), `${pointerSentence}\n`);
});

test("a run without issue.md routes on the task text alone, unchanged (R7)", async () => {
  const specDirectory = specDirectoryWithIssue(undefined);
  const { routingDecision, routerPrompt } = await routeCapturing(routerInputForRun("Add isEven.", specDirectory), specDirectory);
  assert.equal(routerPrompt, "Task: Add isEven.");
  assert.equal(routingDecision.givenContextLevel, 1);
  assert.deepEqual(composeRouterInput("Add isEven.", "  \n"), levelOneRouterInput("Add isEven."));
});

test("a ticket longer than the cap reaches the router cut at 20000 chars (AC8)", async () => {
  const specDirectory = specDirectoryWithIssue("x".repeat(routerTicketCharacterCap + 5000));
  const { routerPrompt } = await routeCapturing(routerInputForRun("task", specDirectory), specDirectory);
  assert.equal(routerTicketCharacterCap, 20000);
  const ticketSection = routerPrompt.slice(routerPrompt.indexOf("Ticket:\n") + "Ticket:\n".length);
  assert.equal(ticketSection.length, 20000);
  assert.ok(ticketSection.startsWith("# Ticket #25"));
});

test("a forced re-rating on resume routes on the spec folder's issue.md, capped, not task.md's pointer (AC9)", async () => {
  const longBody = `Cross-cutting rework. ${"detail ".repeat(4000)}`;
  const specDirectory = specDirectoryWithIssue(longBody);
  const pointerSentence = issueTaskDescription(ticket(longBody), "");
  writeFileSync(join(specDirectory, "task.md"), `${pointerSentence}\n`);
  writeFileSync(join(specDirectory, "complexity.md"), "COMPLEXITY: trivial\n");
  const recorded = await routeCapturing(routerInputForRun(pointerSentence, specDirectory), specDirectory).catch((error) => error);
  assert.ok(recorded instanceof TypeError, "a recorded complexity.md must skip the router");

  const resumedTask = resolveTaskDescription("", specDirectory);
  const { unlinkSync } = await import("node:fs");
  unlinkSync(join(specDirectory, "complexity.md"));
  const { routingDecision, routerPrompt } = await routeCapturing(routerInputForRun(resumedTask, specDirectory), specDirectory);
  assert.equal(routingDecision.source, "routed");
  assert.ok(routerPrompt.startsWith(`Task: ${pointerSentence}\n\nTicket:\n# Ticket #25`));
  assert.ok(routerPrompt.includes("Cross-cutting rework."));
  assert.equal(routerPrompt.length, `Task: ${pointerSentence}\n\nTicket:\n`.length + 20000);
});

test("answers with, without and with a malformed self-report parse the same tier (AC10)", () => {
  const reported = "COMPLEXITY: deep\nCONTEXT-LEVEL: 2 — the body names four modules\nCONTEXT-SUFFICIENCY: enough";
  const bare = "COMPLEXITY: deep";
  const malformed = "COMPLEXITY: deep\nCONTEXT-LEVEL: high\nCONTEXT-SUFFICIENCY: plenty";
  for (const answerText of [reported, bare, malformed]) {
    assert.equal(parseComplexityTier(answerText), "deep");
    assert.deepEqual(parseComplexityAnswer(answerText), { complexityTier: "deep", complexityLineCount: 1 });
  }
  assert.deepEqual(parseRouterSelfReport(reported), {
    judgedContextLevel: 2,
    contextSufficiency: "enough",
    contextWhy: "the body names four modules",
  });
  const unreported = { judgedContextLevel: null, contextSufficiency: null, contextWhy: null };
  assert.deepEqual(parseRouterSelfReport(bare), unreported);
  assert.deepEqual(parseRouterSelfReport(malformed), unreported);
  assert.equal(isRouterSelfReportComplete(parseRouterSelfReport(reported)), true);
  assert.equal(isRouterSelfReportComplete(parseRouterSelfReport(malformed)), false);
});

test("the self-report reads through decoration and spelling variants, and an unparseable answer still falls back to standard", () => {
  assert.deepEqual(parseRouterSelfReport("- **CONTEXT-LEVEL:** 1: title says it all\n> context-sufficiency: Too much."), {
    judgedContextLevel: 1,
    contextSufficiency: "too-much",
    contextWhy: "title says it all",
  });
  assert.equal(parseRouterSelfReport("CONTEXT-SUFFICIENCY: not enough").contextSufficiency, "not-enough");
  assert.equal(parseRouterSelfReport("CONTEXT-LEVEL: 12 — no").judgedContextLevel, null);
  assert.equal(parseRouterSelfReport("CONTEXT-LEVEL: 2").contextWhy, null);
  assert.equal(parseComplexityTier("CONTEXT-LEVEL: 1 — trivial\nCONTEXT-SUFFICIENCY: enough"), "standard");
});

test("a routed run records tier, given and judged level, sufficiency and why in complexity.md and the run log (AC11)", async () => {
  const specDirectory = specDirectoryWithIssue("Rework the error contract of every function.");
  const answerText = "COMPLEXITY: standard\nCONTEXT-LEVEL: 1 — the title alone sufficed\nCONTEXT-SUFFICIENCY: too-much";
  const { routingDecision } = await routeCapturing(routerInputForRun("task", specDirectory), specDirectory, answerText);
  const complexityRecord = readFileSync(join(specDirectory, "complexity.md"), "utf8");
  assert.equal(
    complexityRecord,
    "COMPLEXITY: standard\nGiven context level: 2\nJudged context level: 1 — the title alone sufficed\n" +
      "Context sufficiency: too-much\n",
  );
  assert.equal(parseComplexityTier(complexityRecord), "standard");
  assert.deepEqual(runLogRouting(routingDecision), {
    source: "routed",
    givenContextLevel: 2,
    judgedContextLevel: 1,
    contextSufficiency: "too-much",
    contextWhy: "the title alone sufficed",
  });
});

test("an unreported self-report records as unreported and never blocks routing", async () => {
  const specDirectory = specDirectoryWithIssue(undefined);
  const stubWithoutReport = async () => ({ complexityTier: "trivial", costUsd: 0, durationMs: 1 });
  const routingDecision = await resolveComplexityTier(levelOneRouterInput("task"), specDirectory, specDirectory, [], undefined, stubWithoutReport);
  assert.equal(routingDecision.complexityTier, "trivial");
  assert.equal(
    readFileSync(join(specDirectory, "complexity.md"), "utf8"),
    "COMPLEXITY: trivial\nGiven context level: 1\nJudged context level: unreported\nContext sufficiency: unreported\n",
  );
  assert.deepEqual(runLogRouting(routingDecision), {
    source: "routed",
    givenContextLevel: 1,
    judgedContextLevel: null,
    contextSufficiency: null,
    contextWhy: null,
  });
  assert.equal(runLogRouting(undefined), null);
  const recordedDecision = await resolveComplexityTier(levelOneRouterInput("task"), specDirectory, specDirectory, []);
  assert.deepEqual(runLogRouting(recordedDecision), {
    source: "recorded",
    givenContextLevel: null,
    judgedContextLevel: null,
    contextSufficiency: null,
    contextWhy: null,
  });
});
