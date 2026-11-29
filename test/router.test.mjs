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
  assert.deepEqual(resolveEscalationStep("claude-haiku-5-5", "claude-haiku-5-5"), {
    decision: "escalate",
    nextModelIdentifier: "claude-sonnet-5-5",
  });
  assert.deepEqual(resolveEscalationStep("claude-sonnet-5-5", "claude-sonnet-5-5"), {
    decision: "escalate",
    nextModelIdentifier: "claude-opus-5-5",
  });
});

test("a second rung above the starting model requires permission", () => {
  assert.deepEqual(resolveEscalationStep("claude-sonnet-5-5", "claude-haiku-5-5"), {
    decision: "approval-required",
    nextModelIdentifier: "claude-opus-5-5",
  });
});

test("fable requires permission even as the first rung above the start", () => {
  assert.deepEqual(resolveEscalationStep("claude-opus-5-5", "claude-opus-5-5"), {
    decision: "approval-required",
    nextModelIdentifier: "claude-fable-5-2",
  });
});

test("the ladder top and off-ladder current models cannot escalate", () => {
  assert.deepEqual(resolveEscalationStep("claude-fable-5-2", "claude-opus-5-5"), { decision: "at-top" });
  assert.deepEqual(resolveEscalationStep("some-custom-model", "some-custom-model"), { decision: "at-top" });
});

test("an off-ladder starting model gets no automatic rungs", () => {
  assert.deepEqual(resolveEscalationStep("claude-sonnet-5-5", "some-custom-model"), {
    decision: "approval-required",
    nextModelIdentifier: "claude-opus-5-5",
  });
});

test("fable is escalation-only: no stage tier routes to it by default", () => {
  const stageNames = [
    "plan",
    "research",
    "web-research",
    "solution",
    "tdd",
    "implement",
    "review",
    "merge-request",
    "tickets",
  ];
  for (const stageName of stageNames) {
    for (const tier of ["trivial", "standard", "deep"]) {
      assert.notEqual(modelForStageAtTier(stageName, tier), "claude-fable-5-2");
    }
  }
});

test("tdd routes like implement: opus on standard and deep, a row on trivial though trivial skips it", () => {
  assert.equal(modelForStageAtTier("tdd", "standard"), "claude-opus-5-5");
  assert.equal(modelForStageAtTier("tdd", "deep"), "claude-opus-5-5");
  assert.equal(modelForStageAtTier("tdd", "trivial"), "claude-sonnet-5-5");
});

test("a climb that needs permission is preceded by one same-model retry per run", async () => {
  const { resolveRetryStep } = await import("../dist/router.js");
  assert.deepEqual(resolveRetryStep("claude-opus-5-5", "claude-opus-5-5", false), { decision: "retry-same-model" });
  assert.deepEqual(resolveRetryStep("claude-opus-5-5", "claude-opus-5-5", true), {
    decision: "approval-required",
    nextModelIdentifier: "claude-fable-5-2",
  });
  assert.deepEqual(resolveRetryStep("claude-sonnet-5-5", "claude-sonnet-5-5", false), {
    decision: "escalate",
    nextModelIdentifier: "claude-opus-5-5",
  });
  assert.deepEqual(resolveRetryStep("claude-fable-5-2", "claude-opus-5-5", false), { decision: "at-top" });
});
