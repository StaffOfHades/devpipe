import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBaseCommitSha } from "../../dist/pipeline/baseCommit.js";
import { extractUnresolvedMarkerLines, reviewVerdict } from "../../dist/specification/specMarkers.js";

const unresolvedCount = (documentText) => extractUnresolvedMarkerLines(documentText, "OPEN:").length;

test("one-line OPEN resolved by DECIDED on the next line", () => {
  assert.equal(unresolvedCount("OPEN: pick a color?\nDECIDED: blue — calm.\n"), 0);
});

test("one-line OPEN resolved across a blank gap", () => {
  assert.equal(unresolvedCount("OPEN: pick a color?\n\nDECIDED: blue — calm.\n"), 0);
});

test("one-line OPEN followed by unrelated prose stays unresolved", () => {
  assert.equal(unresolvedCount("OPEN: pick a color?\n\nSome other paragraph.\n"), 1);
});

test("multi-line OPEN resolved by DECIDED terminating the block", () => {
  const documentText =
    "OPEN: What should clamp do when lowerBound > upperBound? The ticket\n" +
    "does not specify; conventions vary.\n" +
    "Needs a decision.\n" +
    "DECIDED: throw an Error naming both bounds, matching\n" +
    "the divide convention.\n";
  assert.equal(unresolvedCount(documentText), 0);
});

test("multi-line OPEN resolved across a blank gap", () => {
  assert.equal(unresolvedCount("OPEN: What should clamp do? The ticket\nis silent on this.\n\nDECIDED: defer.\n"), 0);
});

test("DECIDED elsewhere in the document does not resolve", () => {
  const documentText =
    "OPEN: question one spanning\ntwo lines.\n\nUnrelated paragraph here.\n\nDECIDED: something else entirely.\n";
  assert.equal(unresolvedCount(documentText), 1);
});

test("adjacent OPENs resolve independently", () => {
  assert.equal(unresolvedCount("OPEN: first question?\nOPEN: second question?\nDECIDED: second answered.\n"), 1);
});

test("a heading terminates the question block unresolved", () => {
  assert.equal(unresolvedCount("OPEN: dangling question at section end\n## Next section\nDECIDED: unrelated decision.\n"), 1);
});

test("numbered marker suffix is tolerated", () => {
  assert.equal(unresolvedCount("OPEN-1: pick a color spanning\nmore lines?\nDECIDED: blue.\n"), 0);
});

test("NEEDS-WEB markers use the same resolution convention", () => {
  assert.equal(extractUnresolvedMarkerLines("NEEDS-WEB: current SDK version?\n", "NEEDS-WEB:").length, 1);
  assert.equal(
    extractUnresolvedMarkerLines("NEEDS-WEB: current SDK version?\nDECIDED: 0.3.207 per npm.\n", "NEEDS-WEB:").length,
    0,
  );
});

test("reviewVerdict reads APPROVE and REQUEST_CHANGES, missing otherwise", () => {
  assert.equal(reviewVerdict("findings...\nVERDICT: APPROVE\n"), "APPROVE");
  assert.equal(reviewVerdict("findings...\nVERDICT: REQUEST_CHANGES\n"), "REQUEST_CHANGES");
  assert.equal(reviewVerdict("no verdict line here\n"), "MISSING");
});

test("reviewVerdict favors REQUEST_CHANGES when both verdicts appear", () => {
  assert.equal(reviewVerdict("VERDICT: APPROVE\nsuperseded by\nVERDICT: REQUEST_CHANGES\n"), "REQUEST_CHANGES");
});

test("reviewVerdict counts only lines that start with the marker, decoration tolerated", () => {
  assert.equal(reviewVerdict("**VERDICT: APPROVE**\n"), "APPROVE");
  assert.equal(reviewVerdict("- VERDICT: REQUEST_CHANGES\n"), "REQUEST_CHANGES");
  assert.equal(reviewVerdict("A missing VERDICT: REQUEST_CHANGES line would halt.\nVERDICT: APPROVE\n"), "APPROVE");
  assert.equal(reviewVerdict("The reviewer wrote VERDICT: APPROVE last time.\n"), "MISSING");
});

test("parseBaseCommitSha reads the BASE-COMMIT marker and rejects anything else", () => {
  assert.equal(parseBaseCommitSha("BASE-COMMIT: 0123abcd\n"), "0123abcd");
  assert.equal(parseBaseCommitSha("# notes\n\nBASE-COMMIT: 0123abcd0123abcd0123abcd0123abcd0123abcd\n"), "0123abcd0123abcd0123abcd0123abcd0123abcd");
  assert.equal(parseBaseCommitSha("BASE-COMMIT: not-a-sha\n"), undefined);
  assert.equal(parseBaseCommitSha(""), undefined);
});

test("format 2: decorated markers gate like bare ones", async () => {
  const { extractMarkerLines } = await import("../../dist/specification/specMarkers.js");
  for (const openLine of ["- OPEN: which db?", "  * OPEN: which db?", "6. OPEN: which db?", "**OPEN:** which db?", "**OPEN**: which db?", "> - OPEN-2: which db?"]) {
    assert.equal(unresolvedCount(`${openLine}\n`), 1, openLine);
  }
  assert.equal(unresolvedCount("- OPEN: which db?\n- DECIDED: postgres — already deployed.\n"), 0);
  assert.equal(unresolvedCount("- OPEN: first?\n- OPEN: second?\n  - DECIDED: yes — cheap.\n"), 1);
  assert.equal(extractUnresolvedMarkerLines("3. NEEDS-WEB: current Vitest major?\n", "NEEDS-WEB:").length, 1);
  assert.equal(extractMarkerLines("- DECIDED-2: solution robust — dominates\n", "DECIDED:").length, 1);
  assert.equal(unresolvedCount("- OPENING remarks\n- the OPEN: inside prose\n"), 0);
});
