import assert from "node:assert/strict";

// A guardrail answers with a denial reason, or undefined to let the call through. The label
// names the case when one test checks several paths or commands.
export const denied = (reason, label) =>
  assert.ok(reason !== undefined, label === undefined ? "expected a denial" : `expected a denial: ${label}`);
export const allowed = (reason, label) => assert.equal(reason, undefined, label);
