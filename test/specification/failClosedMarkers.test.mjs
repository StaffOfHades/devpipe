import { test } from "node:test";
import assert from "node:assert/strict";
import { extractUnresolvedMarkerLines, reviewVerdict } from "../../dist/specification/specMarkers.js";

test("a decorated REQUEST_CHANGES verdict is read, and wins over a plain APPROVE", () => {
  for (const requestChangesLine of [
    "**VERDICT:** REQUEST_CHANGES",
    "1. VERDICT: REQUEST_CHANGES",
    "VERDICT: **REQUEST_CHANGES**",
    "VERDICT: _REQUEST_CHANGES_",
    "- [ ] VERDICT: REQUEST_CHANGES",
    "+ `VERDICT`: REQUEST_CHANGES",
  ]) {
    assert.equal(reviewVerdict(`# Review\n\n${requestChangesLine}\n`), "REQUEST_CHANGES", requestChangesLine);
    assert.equal(reviewVerdict(`VERDICT: APPROVE\n\n${requestChangesLine}\n`), "REQUEST_CHANGES", requestChangesLine);
  }
});

test("a verdict line naming both verdicts requests changes", () => {
  assert.equal(reviewVerdict("VERDICT: APPROVE or REQUEST_CHANGES\n"), "REQUEST_CHANGES");
  assert.equal(reviewVerdict("VERDICT: APPROVE — was REQUEST_CHANGES last round\n"), "REQUEST_CHANGES");
});

test("the looser reading approves nothing new and reads no verdict out of prose", () => {
  assert.equal(reviewVerdict("VERDICT: APPROVE\n"), "APPROVE");
  for (const noVerdictDocument of [
    "1. VERDICT: APPROVE\n",
    "- [ ] VERDICT: APPROVE\n",
    "**VERDICT:** APPROVE\n",
    "The finding quotes VERDICT: REQUEST_CHANGES from the last round.\n",
    "| VERDICT: REQUEST_CHANGES |\n",
  ]) {
    assert.equal(reviewVerdict(noVerdictDocument), "MISSING", noVerdictDocument);
  }
  assert.equal(reviewVerdict("VERDICT: APPROVE\n\nThe last round said VERDICT: REQUEST_CHANGES.\n"), "APPROVE");
});

test("a question under a heading or a task-list checkbox is unresolved until a DECIDED: answers it", () => {
  for (const questionLine of ["### OPEN: which store?", "- [ ] OPEN: which store?", "- [x] OPEN: which store?", "1. [ ] **OPEN:** which store?"]) {
    assert.deepEqual(extractUnresolvedMarkerLines(`# Spec\n\n${questionLine}\n\nMore prose.\n`, "OPEN:"), [questionLine]);
    assert.deepEqual(extractUnresolvedMarkerLines(`# Spec\n\n${questionLine}\nDECIDED: postgres — owner said so\n`, "OPEN:"), []);
  }
  assert.deepEqual(extractUnresolvedMarkerLines("## NEEDS-WEB: what is the rate limit?\n", "NEEDS-WEB:"), ["## NEEDS-WEB: what is the rate limit?"]);
});

test("a DECIDED: under a heading or a checkbox answers no question, and a colon-less heading asks none", () => {
  for (const decidedLine of ["## DECIDED: postgres", "- [ ] DECIDED: postgres", "- [x] DECIDED: postgres"]) {
    assert.deepEqual(extractUnresolvedMarkerLines(`OPEN: which store?\n${decidedLine}\n`, "OPEN:"), ["OPEN: which store?"], decidedLine);
  }
  assert.deepEqual(extractUnresolvedMarkerLines("## Open questions\n\n## OPEN questions\n\nNone.\n", "OPEN:"), []);
});
