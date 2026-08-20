import { test } from "node:test";
import assert from "node:assert/strict";
import { escalateModelIdentifier, modelForStageAtTier, parseComplexityTier } from "../dist/router.js";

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

test("escalation climbs the ladder one rung and saturates at the top", () => {
  assert.equal(escalateModelIdentifier("claude-haiku-4-5-20251001"), "claude-sonnet-4-6");
  assert.equal(escalateModelIdentifier("claude-sonnet-4-6"), "claude-opus-4-8");
  assert.equal(escalateModelIdentifier("claude-opus-4-8"), "claude-fable-5");
  assert.equal(escalateModelIdentifier("claude-fable-5"), "claude-fable-5");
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

test("a model off the ladder never escalates", () => {
  assert.equal(escalateModelIdentifier("some-custom-model"), "some-custom-model");
});
