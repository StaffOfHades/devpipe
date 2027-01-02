import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { runValidationCommands } from "../../dist/pipeline/validation.js";

test("a run expected to fail reports its failure as the good outcome", () => {
  const printedLines = [];
  const originalLog = console.log;
  console.log = (line) => printedLines.push(String(line).replace(/\x1b\[[0-9;]*m/g, ""));
  try {
    const validationConfig = { validationCommands: ["false"], timeoutSeconds: 10 };
    assert.equal(runValidationCommands(tmpdir(), validationConfig, {}, "tdd red check (unmarked)", "fail").passed, false);
    assert.equal(runValidationCommands(tmpdir(), validationConfig, {}, "validate").passed, false);
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(printedLines, ["✓ tdd red check (unmarked) fails as expected — false", "✗ validate FAIL — false"]);
});
