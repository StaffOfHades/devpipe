import { test } from "node:test";
import assert from "node:assert/strict";
import { modelForStageAtTier, parseComplexityTier, resolveEscalationStep } from "../dist/router.js";

test("parses each tier case-insensitively from a COMPLEXITY line", () => {
  assert.equal(parseComplexityTier("COMPLEXITY: trivial"), "trivial");
  assert.equal(parseComplexityTier("reasoning first\nCOMPLEXITY: Standard\n"), "standard");
  assert.equal(parseComplexityTier("  COMPLEXITY: DEEP"), "deep");
});

test("unparseable router output falls back to standard, not trivial", () => {
  assert.equal(parseComplexityTier("no marker line at all"), "standard");
  assert.equal(parseComplexityTier("COMPLEXITY: extreme"), "standard");
  assert.equal(parseComplexityTier(""), "standard");
});

test("one rung above the starting model escalates automatically", () => {
  assert.deepEqual(resolveEscalationStep("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001"), {
    decision: "escalate",
    nextModelIdentifier: "claude-sonnet-4-6",
  });
  assert.deepEqual(resolveEscalationStep("claude-sonnet-4-6", "claude-sonnet-4-6"), {
    decision: "escalate",
    nextModelIdentifier: "claude-opus-4-8",
  });
});

test("a second rung above the starting model requires permission", () => {
  assert.deepEqual(resolveEscalationStep("claude-sonnet-4-6", "claude-haiku-4-5-20251001"), {
    decision: "approval-required",
    nextModelIdentifier: "claude-opus-4-8",
  });
});

test("fable requires permission even as the first rung above the start", () => {
  assert.deepEqual(resolveEscalationStep("claude-opus-4-8", "claude-opus-4-8"), {
    decision: "approval-required",
    nextModelIdentifier: "claude-fable-5",
  });
});

test("the ladder top and off-ladder current models cannot escalate", () => {
  assert.deepEqual(resolveEscalationStep("claude-fable-5", "claude-opus-4-8"), { decision: "at-top" });
  assert.deepEqual(resolveEscalationStep("some-custom-model", "some-custom-model"), { decision: "at-top" });
});

test("an off-ladder starting model gets no automatic rungs", () => {
  assert.deepEqual(resolveEscalationStep("claude-sonnet-4-6", "some-custom-model"), {
    decision: "approval-required",
    nextModelIdentifier: "claude-opus-4-8",
  });
});

test("fable is escalation-only: no stage tier routes to it by default", () => {
  const stageNames = [
    "plan",
    "research",
    "web-research",
    "solution",
    "implement",
    "review",
    "merge-request",
    "tickets",
  ];
  for (const stageName of stageNames) {
    for (const tier of ["trivial", "standard", "deep"]) {
      assert.notEqual(modelForStageAtTier(stageName, tier), "claude-fable-5");
    }
  }
});
