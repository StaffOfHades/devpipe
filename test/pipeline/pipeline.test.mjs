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

test("reviewVerdict reads every decoration the lint calls well-formed, so a decorated REQUEST_CHANGES still outvotes APPROVE", () => {
  const decoratedVerdictLines = [
    "**VERDICT:** REQUEST_CHANGES",
    "**VERDICT**: REQUEST_CHANGES",
    "1. VERDICT: REQUEST_CHANGES",
    "2) VERDICT: REQUEST_CHANGES",
    "VERDICT: **REQUEST_CHANGES**",
    "VERDICT: _REQUEST_CHANGES_",
    "VERDICT: `REQUEST_CHANGES`",
    "### VERDICT: REQUEST_CHANGES",
    "- [x] VERDICT: REQUEST_CHANGES",
    "> + **VERDICT-2:** REQUEST_CHANGES\r",
  ];
  for (const verdictLine of decoratedVerdictLines) {
    assert.equal(reviewVerdict(`${verdictLine}\n`), "REQUEST_CHANGES", verdictLine);
    assert.equal(reviewVerdict(`VERDICT: APPROVE\n\n${verdictLine}\n`), "REQUEST_CHANGES", verdictLine);
  }
  assert.equal(reviewVerdict("1. **VERDICT:** _APPROVE_\n"), "APPROVE");
  assert.equal(reviewVerdict("VERDICT: APPROVED\n"), "MISSING");
  assert.equal(reviewVerdict("See 1. VERDICT: APPROVE above.\n"), "MISSING");
});

test("one verdict line naming both verdicts or a second marker is invalid, and voids the review's other verdict lines", async () => {
  const { invalidVerdictLines } = await import("../../dist/specification/specMarkers.js");
  const invalidLines = [
    "VERDICT: APPROVE or REQUEST_CHANGES",
    "VERDICT: APPROVE if the cap test is added, else request_changes",
    "VERDICT: REQUEST_CHANGES (not APPROVE)",
    "- `VERDICT: APPROVE` would be wrong, REQUEST_CHANGES it is",
    "VERDICT: APPROVE — OPEN: one nit left",
    "**VERDICT:** REQUEST_CHANGES, see DECIDED: below",
  ];
  for (const invalidLine of invalidLines) {
    assert.equal(reviewVerdict(`${invalidLine}\n`), "MISSING", invalidLine);
    assert.equal(reviewVerdict(`VERDICT: APPROVE\n\n${invalidLine}\n`), "MISSING", invalidLine);
    assert.equal(reviewVerdict(`VERDICT: REQUEST_CHANGES\n\n${invalidLine}\n`), "MISSING", invalidLine);
    assert.deepEqual(invalidVerdictLines(`intro\n  ${invalidLine}\n`), [invalidLine]);
  }
  assert.equal(reviewVerdict("VERDICT: APPROVE — every change requested last round landed\n"), "APPROVE");
  assert.equal(reviewVerdict("VERDICT: REQUEST_CHANGES — cannot approve until the cap test lands\n"), "REQUEST_CHANGES");
  assert.equal(reviewVerdict("VERDICT: REQUEST_CHANGES — an APPROVED label is not a test\n"), "REQUEST_CHANGES");
  assert.equal(reviewVerdict("VERDICT: APPROVE — the `OPEN:` parser reads headings now\n"), "APPROVE");
});

test("a second marker voids the verdict through every shape the verdict is read in, and code spans pair from the line start", async () => {
  const { carriesSecondGateMarker, invalidVerdictLines } = await import("../../dist/specification/specMarkers.js");
  const invalidLines = [
    "**Verdict:** APPROVE — OPEN: one nit left",
    "+VERDICT: APPROVE — OPEN: nit",
    "verdict: approve, DECIDED: ship it",
    "`VERDICT:` APPROVE — OPEN: one nit `foo`",
    "`VERDICT: APPROVE — OPEN: one nit`",
  ];
  for (const invalidLine of invalidLines) {
    assert.equal(reviewVerdict(`${invalidLine}\n`), "MISSING", invalidLine);
    assert.deepEqual(invalidVerdictLines(`${invalidLine}\n`), [invalidLine]);
  }
  assert.equal(reviewVerdict("`VERDICT:` APPROVE — the `OPEN:` parser reads headings now\n"), "APPROVE");
  assert.equal(reviewVerdict("`VERDICT:` APPROVE\n"), "APPROVE");
  assert.equal(carriesSecondGateMarker("`OPEN:` which db? DECIDED: postgres `x`"), true);
  assert.equal(carriesSecondGateMarker("`OPEN:` should a `DECIDED:` heading count?"), false);
  assert.equal(carriesSecondGateMarker("`OPEN: which db? DECIDED: postgres`"), true);
});

test("a heading titled by a code-spanned marker is a title: no question, no web request, no lint marker", async () => {
  const { markerWordOpening } = await import("../../dist/specification/specMarkers.js");
  assert.equal(unresolvedCount("## `OPEN:` lines behind headings\n\nProse about them.\n"), 0);
  assert.equal(extractUnresolvedMarkerLines("### `NEEDS-WEB:` handling\n", "NEEDS-WEB:").length, 0);
  assert.equal(extractUnresolvedMarkerLines("> ## **`NEEDS-WEB:`** handling\n", "NEEDS-WEB:").length, 0);
  assert.equal(markerWordOpening("## `OPEN:` lines behind headings"), undefined);
  assert.equal(unresolvedCount("## OPEN: which db?\n"), 1);
  assert.equal(unresolvedCount("## **OPEN:** which db?\n"), 1);
  assert.equal(unresolvedCount("- `OPEN:` which db?\n"), 1);
});

test("a marker line carrying a second marker is invalid: the question stays open and the decision decides nothing", async () => {
  const { extractMarkerLines, formatUnresolvedMarkerLines, locateUnresolvedMarkerLines, secondMarkerHint } = await import(
    "../../dist/specification/specMarkers.js"
  );
  const twoMarkerDocuments = [
    "OPEN: which db? DECIDED: postgres\n",
    "OPEN: which db? DECIDED: postgres\nDECIDED: postgres — already deployed.\n",
    "OPEN: which db?\nDECIDED: postgres — OPEN: which version?\n",
    "- **OPEN:** which db? NEEDS-WEB: current postgres major?\n\nDECIDED: postgres\n",
    "OPEN: which db? **OPEN-2:** and which version?\nDECIDED: postgres 17\n",
  ];
  for (const twoMarkerDocument of twoMarkerDocuments) {
    const unresolvedLines = locateUnresolvedMarkerLines(twoMarkerDocument, "OPEN:");
    assert.equal(unresolvedLines.length, 1, twoMarkerDocument);
    assert.equal(unresolvedLines[0].carriesSecondMarker, true, twoMarkerDocument);
  }
  assert.deepEqual(formatUnresolvedMarkerLines("plan.md", twoMarkerDocuments[0], "OPEN:"), [
    "plan.md:1  OPEN: which db? DECIDED: postgres",
    `  ${secondMarkerHint}`,
  ]);
  assert.equal(extractUnresolvedMarkerLines("NEEDS-WEB: vitest major? OPEN: or jest?\nDECIDED: 3\n", "NEEDS-WEB:").length, 1);
  assert.equal(extractMarkerLines("DECIDED: solution robust — OPEN: or hybrid?\n", "DECIDED:").length, 0);
  assert.equal(unresolvedCount("OPEN: should a `DECIDED:` heading count?\nDECIDED: no — the `OPEN:` above it stays open.\n"), 0);
  assert.equal(unresolvedCount("OPEN: do we REOPEN: the ticket?\nDECIDED: no.\n"), 0);
  assert.equal(extractMarkerLines("DECIDED: solution robust — `OPEN:` lines stay as they are\n", "DECIDED:").length, 1);
});

test("format 4: a marker behind a heading or a task-list checkbox gates, and the lint reads it the same way", async () => {
  const { extractMarkerLines, markerWordOpening } = await import("../../dist/specification/specMarkers.js");
  for (const openLine of ["### OPEN: which db?", "# OPEN: which db?", "- [ ] OPEN: which db?", "* [x] OPEN: which db?", "1. [ ] **OPEN:** which db?", "> ## OPEN-2: which db?"]) {
    assert.equal(unresolvedCount(`${openLine}\n`), 1, openLine);
    assert.equal(markerWordOpening(openLine), "OPEN", openLine);
  }
  assert.equal(extractUnresolvedMarkerLines("### NEEDS-WEB: current Vitest major?\n", "NEEDS-WEB:").length, 1);
  assert.equal(unresolvedCount("### OPEN: which db?\n\nDECIDED: postgres — already deployed.\n"), 0);
  assert.equal(unresolvedCount("- [ ] OPEN: which db?\n- [x] DECIDED: postgres — already deployed.\n"), 0);
  assert.equal(unresolvedCount("## OPEN\n\n## Open questions\n\n####### OPEN: seven hashes is prose\n- [] OPEN: not a checkbox\n"), 0);
});

test("the wider verdict and marker reading lets no new shape through", async () => {
  const { startsWrappedLine } = await import("../../dist/specification/specMarkers.js");
  for (const suffixedVerdictLine of ["VERDICT: APPROVE_WITH_NITS", "VERDICT: **APPROVE_WITH_COMMENTS**", "VERDICT: APPROVE__ISH"]) {
    assert.equal(reviewVerdict(`${suffixedVerdictLine}\n`), "MISSING", suffixedVerdictLine);
  }
  for (const quotedVerdictLine of ["1. `VERDICT: APPROVE` was the wrong call last round", "- `VERDICT: APPROVE` was the wrong call last round", "+ `VERDICT: APPROVE`, then two findings"]) {
    assert.equal(reviewVerdict(`${quotedVerdictLine}\n`), "MISSING", quotedVerdictLine);
  }
  assert.equal(reviewVerdict("- `VERDICT: REQUEST_CHANGES`\n\nVERDICT: APPROVE\n"), "REQUEST_CHANGES");
  assert.equal(reviewVerdict("`VERDICT: APPROVE`.\n"), "APPROVE");
  const headingQuestionThenAnswer = ["### OPEN: a question long enough to wrap", "onto a second line", "DECIDED: answered"];
  assert.equal(startsWrappedLine(headingQuestionThenAnswer, 2), false);
  for (const emphasisedVerdictLine of ["VERDICT: **APPROVE**", "VERDICT: `REQUEST_CHANGES`", "VERDICT: _APPROVE_"]) {
    assert.equal(startsWrappedLine(["All findings addressed", emphasisedVerdictLine], 1), false, emphasisedVerdictLine);
  }
});

test("a DECIDED: heading or unticked box is no decision: it answers no question and decides no solution", async () => {
  const { extractMarkerLines } = await import("../../dist/specification/specMarkers.js");
  const pendingDecisionDocuments = [
    "OPEN: also migrate the cache?\n## DECIDED: solution robust — dominates\n",
    "OPEN: also migrate the cache?\n\n## DECIDED: solution robust — dominates\n",
    "OPEN: also migrate the cache?\n\n> ### DECIDED: solution robust — dominates\n",
    "> OPEN: also migrate the cache?\n>\n> ## DECIDED: solution robust — dominates\n",
    "### OPEN: which db?\n\n### DECIDED: postgres\n",
    "OPEN: which db?\n- [ ] DECIDED: pick postgres or sqlite\n",
    "- [ ] OPEN: which db?\n\n1. [ ] **DECIDED:** postgres\n",
  ];
  for (const pendingDecisionDocument of pendingDecisionDocuments) {
    assert.equal(unresolvedCount(pendingDecisionDocument), 1, pendingDecisionDocument);
  }
  for (const pendingSolutionLine of ["## DECIDED: solution robust — dominates", "- [ ] DECIDED: solution robust", "> # DECIDED: solution robust"]) {
    assert.equal(extractMarkerLines(`${pendingSolutionLine}\n`, "DECIDED:").length, 0, pendingSolutionLine);
  }
  assert.equal(extractMarkerLines("- [x] **DECIDED:** solution robust\n", "DECIDED:").length, 1);
  assert.equal(unresolvedCount("> OPEN: which db?\n>\n> DECIDED: postgres\n"), 0);
  assert.equal(unresolvedCount("> OPEN: which db?\n> ## Next section\n> DECIDED: something else\n"), 1);
});

test("a verdict held back as a quote or an unticked box never approves, and still requests changes", () => {
  const linesThatDoNotApprove = [
    "- [ ] VERDICT: APPROVE",
    "1. [ ] **VERDICT:** APPROVE",
    "1. VERDICT: APPROVE was the wrong call last round",
    "- VERDICT: APPROVE was the wrong call last round",
    "* **VERDICT:** APPROVE — as written in round 1",
    "`VERDICT: APPROVE` — clean",
  ];
  for (const lineThatDoesNotApprove of linesThatDoNotApprove) {
    assert.equal(reviewVerdict(`${lineThatDoesNotApprove}\n`), "MISSING", lineThatDoesNotApprove);
  }
  const linesThatOutvoteApprove = [
    "`VERDICT: REQUEST_CHANGES` — two findings below",
    "`VERDICT:` REQUEST_CHANGES",
    "`VERDICT`: REQUEST_CHANGES",
    "2. VERDICT: REQUEST_CHANGES from round 1 is resolved",
  ];
  for (const lineThatOutvotesApprove of linesThatOutvoteApprove) {
    assert.equal(reviewVerdict(`VERDICT: APPROVE\n\n${lineThatOutvotesApprove}\n`), "REQUEST_CHANGES", lineThatOutvotesApprove);
  }
  assert.equal(reviewVerdict("`VERDICT:` APPROVE\n"), "APPROVE");
  assert.equal(reviewVerdict("- **VERDICT:** APPROVE.\n"), "APPROVE");
  assert.equal(reviewVerdict("**VERDICT:** APPROVE — clean\n"), "APPROVE");
  assert.equal(reviewVerdict("- [x] VERDICT: APPROVE\n- [ ] VERDICT: REQUEST_CHANGES\n"), "APPROVE");
  assert.equal(reviewVerdict("- [ ] VERDICT: APPROVE\n- [x] VERDICT: REQUEST_CHANGES\n"), "REQUEST_CHANGES");
  // Letters of any script are prose: \W would read them as punctuation closing the item.
  for (const quotedInAnotherScript of ["1. VERDICT: APPROVE был ошибочным", "- [x] VERDICT: APPROVE — ошибка", "- VERDICT: APPROVE 是错误的", "VERDICT: APPROVEД"]) {
    assert.equal(reviewVerdict(`${quotedInAnotherScript}\n`), "MISSING", quotedInAnotherScript);
  }
  assert.equal(reviewVerdict("1. VERDICT: APPROVE。\n"), "APPROVE");
});

test("a section title opening with a marker word is neither a lint finding nor a marker that hides a wrapped sentence", async () => {
  const { startsWrappedLine, markerWordTitlesSection } = await import("../../dist/specification/specMarkers.js");
  for (const sectionTitle of ["## VERDICT", "## OPEN questions", "### DECIDED", "> ## NEEDS-WEB"]) {
    assert.equal(markerWordTitlesSection(sectionTitle), true, sectionTitle);
  }
  for (const markerOrProse of ["## OPEN: which db?", "## DECIDED: solution robust", "OPEN questions", "## Opening"]) {
    assert.equal(markerWordTitlesSection(markerOrProse), false, markerOrProse);
  }
  assert.equal(startsWrappedLine(["## OPEN questions", "some prose that continues onto the", "OPEN: in plan.md stays unanswered"], 2), true);
  assert.equal(startsWrappedLine(["## OPEN: a real question", "that continues onto the", "DECIDED: answered"], 2), false);
  // A DECIDED: heading decides nothing, so it opens no marker block either.
  assert.equal(startsWrappedLine(["## DECIDED: solution robust", "some prose that continues onto the", "OPEN: in plan.md stays unanswered"], 2), true);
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
