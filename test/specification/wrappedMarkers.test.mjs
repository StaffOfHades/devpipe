import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractUnresolvedMarkerLines,
  formatUnresolvedMarkerLines,
  locateUnresolvedMarkerLines,
} from "../../dist/specification/specMarkers.js";
import { lintSpecFolder } from "../../dist/specification/specLint.js";
import { openQuestionListLines } from "../../dist/stage/interactive.js";
import { runValidationCommands } from "../../dist/pipeline/validation.js";

// The 2026-11-28 solution session: a hard-wrapped sentence put OPEN: at a line start and
// approval was refused with no hint of which line or why.
const wrappedSolution = [
  "# Solution",
  "",
  "Halting on divergence keeps the human in the loop: a",
  "OPEN: in plan.md blocks approval until it is answered.",
  "",
  "OPEN: which archetype?",
  "DECIDED: robust — owner chose it",
  "",
].join("\n");

test("a marker opening a wrapped sentence still gates, and is located and flagged", () => {
  assert.deepEqual(extractUnresolvedMarkerLines(wrappedSolution, "OPEN:"), ["OPEN: in plan.md blocks approval until it is answered."]);
  assert.deepEqual(locateUnresolvedMarkerLines(wrappedSolution, "OPEN:"), [
    { lineNumber: 4, text: "OPEN: in plan.md blocks approval until it is answered.", startsWrappedLine: true, carriesSecondMarker: false },
  ]);
  const haltLines = formatUnresolvedMarkerLines("solution.md", wrappedSolution, "OPEN:");
  assert.equal(haltLines[0], "solution.md:4  OPEN: in plan.md blocks approval until it is answered.");
  assert.match(haltLines[1], /wrapped sentence/);
});

test("deliberate questions are not flagged as wraps", () => {
  const deliberateShapes = [
    "Intro paragraph.\n\nOPEN: after a blank line?\n",
    "Context ends with a full stop.\nOPEN: right under a finished sentence?\n",
    "Context that runs on\n- OPEN: a bullet is deliberate?\n",
    "## Questions\nOPEN: under a heading?\n",
    "OPEN: first question\nOPEN: second question right under it?\n",
    "OPEN: at the top of the file?\n",
    "Options considered:\n- sqlite\n- postgres\nOPEN: under a list whose items carry no full stop?\n",
    "1. first option\nOPEN: under a numbered list?\n",
  ];
  for (const documentText of deliberateShapes) {
    for (const unresolvedLine of locateUnresolvedMarkerLines(documentText, "OPEN:")) {
      assert.equal(unresolvedLine.startsWrappedLine, false, documentText);
    }
  }
});

test("a marker indented under a list item is that item's wrap", () => {
  const wrappedBullet = "- a bullet whose text wraps onto a\n  OPEN: line here.\n";
  assert.equal(locateUnresolvedMarkerLines(wrappedBullet, "OPEN:")[0].startsWrappedLine, true);
});

test("lint leaves well-formed markers alone: an answer under a multi-line question, a verdict under a summary", () => {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-wrapped-"));
  writeFileSync(
    join(specDirectory, "requirements.md"),
    "# Requirements\n\nOPEN: which db should we use given\nthe constraints on hosting\nDECIDED: postgres — owner\n\nOptions:\n- sqlite\n- postgres\nDECIDED: postgres again\n",
  );
  writeFileSync(join(specDirectory, "review.md"), "Review summary line\nVERDICT: APPROVE\n");
  assert.deepEqual(lintSpecFolder(specDirectory), []);
});

test("lint names a marker word opening a wrapped line instead of calling it malformed", () => {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-wrapped-"));
  writeFileSync(join(specDirectory, "requirements.md"), "# Requirements\n");
  writeFileSync(
    join(specDirectory, "review.md"),
    [
      "VERDICT: APPROVE",
      "",
      "The solution chose a",
      "DECIDED hybrid: status-quo, plus robust's line attribution.",
      "",
      "DECIDED (2026-11-28): a real but malformed decision",
      "",
      "OPEN: why?",
      "DECIDED: an answer under its question is no wrap",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    lintSpecFolder(specDirectory).map((specFormatFinding) => specFormatFinding.finding),
    [
      "line 4 starts with DECIDED inside a wrapped sentence: DECIDED hybrid: status-quo, plus robust's line attribution.",
      "malformed marker line: DECIDED (2026-11-28): a real but malformed decision",
    ],
  );
});

test("the interactive open list numbers each question with its file and line", () => {
  assert.deepEqual(openQuestionListLines("solution.md", locateUnresolvedMarkerLines(wrappedSolution, "OPEN:")), [
    "  1. solution.md:4  OPEN: in plan.md blocks approval until it is answered.",
    "     ↳ looks like a wrapped sentence, not a question: reword or join it so the line does not start with the marker",
  ]);
});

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
