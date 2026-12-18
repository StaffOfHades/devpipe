import { test } from "node:test";
import assert from "node:assert/strict";
import {
  complexityTiers,
  fableModelIdentifier,
  haikuModelIdentifier,
  modelForStageAtTier,
  opusModelIdentifier,
  parseComplexityTier,
  resolveEscalationStep,
  sonnetModelIdentifier,
} from "../../dist/routing/router.js";
import { stageNames } from "../../dist/stage/stages.js";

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
  assert.deepEqual(resolveEscalationStep(haikuModelIdentifier, haikuModelIdentifier), {
    decision: "escalate",
    nextModelIdentifier: sonnetModelIdentifier,
  });
  assert.deepEqual(resolveEscalationStep(sonnetModelIdentifier, sonnetModelIdentifier), {
    decision: "escalate",
    nextModelIdentifier: opusModelIdentifier,
  });
});

test("a second rung above the starting model requires permission", () => {
  assert.deepEqual(resolveEscalationStep(sonnetModelIdentifier, haikuModelIdentifier), {
    decision: "approval-required",
    nextModelIdentifier: opusModelIdentifier,
  });
});

test("fable requires permission even as the first rung above the start", () => {
  assert.deepEqual(resolveEscalationStep(opusModelIdentifier, opusModelIdentifier), {
    decision: "approval-required",
    nextModelIdentifier: fableModelIdentifier,
  });
});

test("the ladder top and off-ladder current models cannot escalate", () => {
  assert.deepEqual(resolveEscalationStep(fableModelIdentifier, opusModelIdentifier), { decision: "at-top" });
  assert.deepEqual(resolveEscalationStep("some-custom-model", "some-custom-model"), { decision: "at-top" });
});

test("an off-ladder starting model gets no automatic rungs", () => {
  assert.deepEqual(resolveEscalationStep(sonnetModelIdentifier, "some-custom-model"), {
    decision: "approval-required",
    nextModelIdentifier: opusModelIdentifier,
  });
});

test("fable is escalation-only: no stage tier routes to it by default", () => {
  for (const stageName of stageNames) {
    for (const tier of complexityTiers) {
      assert.notEqual(modelForStageAtTier(stageName, tier), fableModelIdentifier);
    }
  }
});

test("tdd routes like implement: opus on standard and deep, a row on trivial though trivial skips it", () => {
  assert.equal(modelForStageAtTier("tdd", "standard"), opusModelIdentifier);
  assert.equal(modelForStageAtTier("tdd", "deep"), opusModelIdentifier);
  assert.equal(modelForStageAtTier("tdd", "trivial"), sonnetModelIdentifier);
});

test("a climb that needs permission is preceded by one same-model retry per run", async () => {
  const { resolveRetryStep } = await import("../../dist/routing/router.js");
  assert.deepEqual(resolveRetryStep(opusModelIdentifier, opusModelIdentifier, false), { decision: "retry-same-model" });
  assert.deepEqual(resolveRetryStep(opusModelIdentifier, opusModelIdentifier, true), {
    decision: "approval-required",
    nextModelIdentifier: fableModelIdentifier,
  });
  assert.deepEqual(resolveRetryStep(sonnetModelIdentifier, sonnetModelIdentifier, false), {
    decision: "escalate",
    nextModelIdentifier: opusModelIdentifier,
  });
  assert.deepEqual(resolveRetryStep(fableModelIdentifier, opusModelIdentifier, false), { decision: "at-top" });
});
