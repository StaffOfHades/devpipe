import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintSpecFolder } from "../../dist/specification/specLint.js";
import {
  parseReviewMapEntries,
  reviewMapFindings,
  reviewMapHaltCondition,
  reviewTierOneEntryCap,
} from "../../dist/specification/reviewMap.js";
import { reviewMapFileNames } from "../../dist/specification/specFileNames.js";
import { specDocumentLineCap } from "../../dist/specification/specFormat.js";
import {
  implementModelAfterPreemptedReviewEdge,
  implementResumeFlagsAfterPreemptedReviewEdge,
  reviewGateBeforeVerdictEdge,
  reviewMapHaltDecision,
} from "../../dist/pipeline/reviewGate.js";
import { reviewMapChangedPaths, reviewMapReport } from "../../dist/specification/reviewMapReport.js";
import { opusModelIdentifier, sonnetModelIdentifier } from "../../dist/routing/router.js";
import { formatReviewMapReport } from "../../dist/specification/reviewMapReport.js";
import {
  assembleReviewPostBody,
  noteReviewMapConditionInReview,
  reviewPostBodyCapUtf16CodeUnits,
  reviewPostBodyOverCapMessage,
} from "../../dist/commands/review.js";

const withoutAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

const tierOneCapReason = (entryCount) => `tier 1 has ${entryCount} entries, cap is ${reviewTierOneEntryCap}`;
const lineCapReason = (fileName, lineCount) => `${fileName} has ${lineCount} lines, cap is ${specDocumentLineCap}`;
const temporaryDirectory = () => mkdtempSync(join(tmpdir(), "devpipe-review-map-test-"));

function specFolderWithMap(tierBodies, { coverage = "# Coverage map\n\nAll criteria covered.\n", omit = [] } = {}) {
  const specDirectory = temporaryDirectory();
  const bodies = { ...tierBodies };
  for (let tierNumber = 1; tierNumber <= 4; tierNumber += 1) {
    const fileName = `review-tier-${tierNumber}.md`;
    if (omit.includes(fileName)) continue;
    writeFileSync(join(specDirectory, fileName), `# Tier ${tierNumber}\n\n${bodies[tierNumber] ?? ""}`);
  }
  if (!omit.includes("review-coverage.md")) writeFileSync(join(specDirectory, "review-coverage.md"), coverage);
  return specDirectory;
}

const noFindings = { missingMapFiles: [], unplacedPaths: [], pathsInSeveralTiersWithoutRanges: [] };

test("entries are column-0 bullets placed by their first backticked path or path:range", () => {
  const tierDocument = [
    "# Tier 1 — Must review",
    "",
    "Prose about the tier, not an entry.",
    "- `src/a.ts:10-20` does the retry cap still hold?",
    "- `./src/b.ts` new public export",
    "  - `src/nested.ts` nested bullet, not an entry",
    "- a finding written without a path",
    "- `src/c.ts:7` single line",
  ].join("\n");
  assert.deepEqual(parseReviewMapEntries(tierDocument), [
    { path: "src/a.ts", lineRange: "10-20" },
    { path: "src/b.ts", lineRange: undefined },
    { path: undefined, lineRange: undefined },
    { path: "src/c.ts", lineRange: "7" },
  ]);
  assert.deepEqual(parseReviewMapEntries("# Tier 2 — Verify the assumption\n"), []);
});

test("every list style a model writes by habit is an entry; nested items and thematic breaks are not", () => {
  const tierDocument = [
    "# Tier 1 — Must review",
    "* `src/a.ts` star",
    "+ `src/b.ts` plus",
    "-\t`src/c.ts` tab after the dash",
    "1. `src/d.ts` numbered",
    "2) `src/e.ts` numbered with a paren",
    "   - `src/nested.ts` indented to the content column of the item above",
    "",
    "   - `src/nested-after-gap.ts` still nested",
    "* * *",
    "---",
    "**bold prose, not an item**",
  ].join("\n");
  assert.deepEqual(
    parseReviewMapEntries(tierDocument).map((entry) => entry.path),
    ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"],
  );
  const wholeListIndented = "# Tier 1\n\n  - `src/a.ts` one\n  - `src/b.ts` two\n    - `src/c.ts` nested\n";
  assert.deepEqual(parseReviewMapEntries(wholeListIndented).map((entry) => entry.path), ["src/a.ts", "src/b.ts"]);
  const itemAfterProse = "- `src/a.ts` one\nprose at column 0\n  - `src/b.ts` an entry again\n";
  assert.equal(parseReviewMapEntries(itemAfterProse).length, 2);
});

test("tier 1 written as a numbered, starred or indented list still halts at 5 entries", () => {
  const entryLines = (bulletFor) =>
    Array.from({ length: 5 }, (_, index) => `${bulletFor(index)}\`src/file${index}.ts:1-5\` question ${index}?`).join("\n") + "\n";
  for (const bulletFor of [(index) => `${index + 1}. `, () => "* ", () => "  - ", () => "-\t"]) {
    const haltCondition = reviewMapHaltCondition(specFolderWithMap({ 1: entryLines(bulletFor) }));
    assert.equal(haltCondition?.haltReason, tierOneCapReason(5));
  }
});

test("a tier written without a list is read by its backticked lines: table rows and per-entry headings", () => {
  const tableDocument = [
    "# Tier 1 — Must review",
    "",
    "| `path:range` | Question |",
    "| --- | :--- |",
    "| `src/a.ts:10-20` | does the retry cap hold? |",
    "| `./src/b.ts` | new public export |",
  ].join("\n");
  assert.deepEqual(parseReviewMapEntries(tableDocument), [
    { path: "src/a.ts", lineRange: "10-20" },
    { path: "src/b.ts", lineRange: undefined },
  ]);
  const headingDocument = "# Tier 1\n\n### `src/a.ts:1-9`\n\nKeep the swap?\n\n### `src/b.ts`\n\nPublic export.\n";
  assert.deepEqual(
    parseReviewMapEntries(headingDocument).map((entry) => entry.path),
    ["src/a.ts", "src/b.ts"],
  );
  assert.deepEqual(parseReviewMapEntries("# Tier 1 — Must review\n\nNone.\n"), []);
});

test("a blockquoted list keeps its nesting, and CRLF line endings change nothing", () => {
  const blockquotedDocument = "# Tier 1\n\n> - `src/a.ts` one\n>   - `src/nested.ts` nested\n> - `src/b.ts` two\n";
  assert.deepEqual(
    parseReviewMapEntries(blockquotedDocument).map((entry) => entry.path),
    ["src/a.ts", "src/b.ts"],
  );
  const windowsDocument = "# Tier 1\r\n\r\n- `src/a.ts:1-2` one\r\n* * *\r\n- `src/b.ts` two\r\n";
  assert.deepEqual(parseReviewMapEntries(windowsDocument), [
    { path: "src/a.ts", lineRange: "1-2" },
    { path: "src/b.ts", lineRange: undefined },
  ]);
});

test("tier 1 written as a table, as per-entry headings or as a blockquoted list still halts at 5 entries", () => {
  const fiveOf = (lineFor) => Array.from({ length: 5 }, (_, index) => lineFor(`\`src/file${index}.ts:1-5\``, index)).join("\n") + "\n";
  const nonListLayouts = [
    "| Range | Question |\n| --- | --- |\n" + fiveOf((range, index) => `| ${range} | question ${index}? |`),
    fiveOf((range, index) => `### ${range}\n\nQuestion ${index}?\n`),
    fiveOf((range, index) => `> - ${range} question ${index}?`),
  ];
  for (const tierOneBody of nonListLayouts) {
    assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: tierOneBody }))?.haltReason, tierOneCapReason(5));
  }
  const fourRowTable = "| `path:range` | Question |\n|---|---|\n" + fiveOf((range) => `| ${range} | q? |`).split("\n").slice(0, 4).join("\n") + "\n";
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: fourRowTable })), undefined);
});

test("a bullet without a backticked token is a group heading when its nested items carry one", () => {
  const groupedByKind = [
    "# Tier 1 — Must review",
    "",
    "- Security boundary",
    "  - `src/auth.ts:10-20` is the token still checked?",
    "    - why: `verifyToken` moved, sub-detail of the entry above",
    "  - `./src/session.ts` does logout clear it?",
    "- **Public contract**",
    "  - Exports",
    "    - `src/index.ts:3` is the new export intended?",
    "- a finding written without a path",
    "  - why: nothing nested names one either",
  ].join("\n");
  assert.deepEqual(parseReviewMapEntries(groupedByKind), [
    { path: "src/auth.ts", lineRange: "10-20" },
    { path: "src/session.ts", lineRange: undefined },
    { path: "src/index.ts", lineRange: "3" },
    { path: undefined, lineRange: undefined },
  ]);
  const findingWithKeyedDetail = "- **Finding 1**: the cap fails open\n  - File: `src/a.ts:1-5`\n  - Question: should it halt?\n";
  assert.deepEqual(parseReviewMapEntries(findingWithKeyedDetail), [{ path: "src/a.ts", lineRange: "1-5" }]);
});

test("a file bullet whose nested items open with a bare line range is one entry per range", () => {
  const groupedByFile = [
    "- `src/a.ts`",
    "  - `10-20` is the swap intended?",
    "  - `:30` and this default?",
    "  - `L40-L52` irreversible delete?",
    "- `src/b.ts:1-9` one question",
    "  - why: `clamp(5, 10, 0)` now returns 5",
    "  - the requirement says nothing",
  ].join("\n");
  assert.deepEqual(parseReviewMapEntries(groupedByFile), [
    { path: "src/a.ts", lineRange: "10-20" },
    { path: "src/a.ts", lineRange: "30" },
    { path: "src/a.ts", lineRange: "40-52" },
    { path: "src/b.ts", lineRange: "1-9" },
  ]);
});

test("an entry with its own range or question stays an entry beside its nested ranges", () => {
  const rangedParent = "- `src/a.ts:1-9` is the swap intended?\n  - `:30` and is this default intended?\n";
  assert.deepEqual(parseReviewMapEntries(rangedParent), [
    { path: "src/a.ts", lineRange: "1-9" },
    { path: "src/a.ts", lineRange: "30" },
  ]);
  const unrangedParentWithQuestion = "- `src/a.ts` is the new export intended?\n  - `L12-L18` and this default?\n";
  assert.deepEqual(parseReviewMapEntries(unrangedParentWithQuestion), [
    { path: "src/a.ts", lineRange: undefined },
    { path: "src/a.ts", lineRange: "12-18" },
  ]);
  const punctuatedFileHeading = "- **`src/a.ts`**:\n  - `10-20` is the swap intended?\n  - `30` and this default?\n";
  assert.deepEqual(parseReviewMapEntries(punctuatedFileHeading), [
    { path: "src/a.ts", lineRange: "10-20" },
    { path: "src/a.ts", lineRange: "30" },
  ]);
});

test("every item nested in a bare file heading is one entry of that file, ranged or not", () => {
  const questionsInProse = [
    "- `src/a.ts`",
    "  - lines 10-20: is the swap intended?",
    "  - `parse()` contract intended?",
    "    - why: `parse` now throws",
    "  - `:30` and this default?",
    "- `./src/b.ts`:",
    "  - one question only",
    "- `src/c.ts`",
  ].join("\n");
  assert.deepEqual(parseReviewMapEntries(questionsInProse), [
    { path: "src/a.ts", lineRange: undefined },
    { path: "src/a.ts", lineRange: undefined },
    { path: "src/a.ts", lineRange: "30" },
    { path: "src/b.ts", lineRange: undefined },
    { path: "src/c.ts", lineRange: undefined },
  ]);
  const rangedHeadingWithQuestions = "- `src/a.ts:1-50`\n  - is the swap intended?\n  - `12` and this default?\n    - `L40-L44` and this one?\n";
  assert.deepEqual(parseReviewMapEntries(rangedHeadingWithQuestions), [
    { path: "src/a.ts", lineRange: "1-50" },
    { path: "src/a.ts", lineRange: "12" },
    { path: "src/a.ts", lineRange: "40-44" },
  ]);
  const rangedHeadingOverOtherRanges = "- `src/a.ts:1-9`\n  - `:30` is this default intended?\n";
  assert.deepEqual(parseReviewMapEntries(rangedHeadingOverOtherRanges), [
    { path: "src/a.ts", lineRange: "1-9" },
    { path: "src/a.ts", lineRange: "30" },
  ]);
});

test("a backticked number under an entry with its own text is a quoted value, not a line", () => {
  const entryWithNumericDetail = [
    "- `src/retry.ts:4-9` is the new default intended?",
    "  - `5` retries by default",
    "  - `10` seconds timeout",
    "- `src/config.ts` is the limit still read from the environment?",
    "  - `3` attempts before giving up",
  ].join("\n");
  assert.deepEqual(parseReviewMapEntries(entryWithNumericDetail), [
    { path: "src/retry.ts", lineRange: "4-9" },
    { path: "src/config.ts", lineRange: undefined },
  ]);
});

test("tier 1 grouped under category or file bullets still halts at 5 entries, and its nested paths count as placed", () => {
  const nestedEntries = (firstIndex, entryCount, bullet = "  - ") =>
    Array.from({ length: entryCount }, (_, offset) => `${bullet}\`src/file${firstIndex + offset}.ts:1-5\` question?`).join("\n");
  const groupedLayouts = [
    `- Security\n${nestedEntries(0, 3)}\n- Contracts\n${nestedEntries(3, 2)}\n`,
    `1. **Security**\n${nestedEntries(0, 3, "   - ")}\n2. **Contracts**\n${nestedEntries(3, 2, "   * ")}\n`,
    `> - Security\n${nestedEntries(0, 3, ">   - ")}\n> - Contracts\n${nestedEntries(3, 2, ">   - ")}\n`,
    `- Judgment calls\n  - Parser\n${nestedEntries(0, 4, "    - ")}\n  - Gate\n${nestedEntries(4, 1, "    - ")}\n`,
  ];
  const changedPaths = Array.from({ length: 5 }, (_, index) => `src/file${index}.ts`);
  for (const tierOneBody of groupedLayouts) {
    const specDirectory = specFolderWithMap({ 1: tierOneBody });
    assert.equal(reviewMapHaltCondition(specDirectory)?.haltReason, tierOneCapReason(5));
    assert.deepEqual(reviewMapFindings(changedPaths, specDirectory), noFindings);
  }
  const fiveRangesInOneFile = "- `src/a.ts`\n" + Array.from({ length: 5 }, (_, index) => `  - \`${index * 10 + 1}-${index * 10 + 9}\` question?`).join("\n") + "\n";
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: fiveRangesInOneFile }))?.haltReason, tierOneCapReason(5));
  const fourRangedParentsEachWithANestedRange = Array.from(
    { length: 4 },
    (_, index) => `- \`src/file${index}.ts:1-9\` is the swap intended?\n  - \`:30\` and is this default intended?\n`,
  ).join("");
  assert.equal(
    reviewMapHaltCondition(specFolderWithMap({ 1: fourRangedParentsEachWithANestedRange }))?.haltReason,
    tierOneCapReason(8),
  );
  const fourFileHeadingsEachOver = (firstQuestion, secondQuestion, range = "") =>
    Array.from({ length: 4 }, (_, index) => `- \`src/file${index}.ts${range}\`\n  - ${firstQuestion}\n  - ${secondQuestion}\n`).join("");
  for (const tierOneBody of [
    fourFileHeadingsEachOver("lines 10-20: swap intended?", "line 30: default?"),
    fourFileHeadingsEachOver("`parse()` contract intended?", "`format()` default intended?"),
    fourFileHeadingsEachOver("swap intended?", "default?", ":1-50"),
  ]) {
    const specDirectory = specFolderWithMap({ 1: tierOneBody });
    assert.equal(reviewMapHaltCondition(specDirectory)?.haltReason, tierOneCapReason(8));
    assert.deepEqual(reviewMapFindings(changedPaths.slice(0, 4), specDirectory), noFindings);
  }
  const fourFileHeadingsEachOverOneQuestion = Array.from(
    { length: 4 },
    (_, index) => `- \`src/file${index}.ts\`\n  - is the swap intended?\n    - why: the requirement says nothing\n`,
  ).join("");
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: fourFileHeadingsEachOverOneQuestion })), undefined);
  const fourEntriesWithNumericDetail = Array.from(
    { length: 4 },
    (_, index) => `- \`src/file${index}.ts:1-9\` is the default intended?\n  - \`5\` retries by default\n  - \`10\` seconds timeout\n`,
  ).join("");
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: fourEntriesWithNumericDetail })), undefined);
  const fourGrouped = `- Security\n${nestedEntries(0, 2)}\n- Contracts\n${nestedEntries(2, 2)}\n`;
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: fourGrouped })), undefined);
  const fourEntriesWithDetail = Array.from({ length: 4 }, (_, index) => `- \`src/file${index}.ts\` question?\n  - why: \`value\` changes\n  - where: \`caller.ts\`\n`).join("");
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: fourEntriesWithDetail })), undefined);
});

test("an empty tier 1 that says so in prose does not halt", () => {
  for (const emptyTierOneBody of ["None.\n", "No must-review areas in this change.\n", "## Entries\n\nNone.\n", ""]) {
    assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: emptyTierOneBody })), undefined);
  }
});

test("a full, consistent map reports nothing and prints a clean line", () => {
  const specDirectory = specFolderWithMap({ 1: "- `src/a.ts:1-9` judgment call?\n", 4: "- `test/a.test.ts` tests\n" });
  const findings = reviewMapFindings(["src/a.ts", "test/a.test.ts"], specDirectory);
  assert.deepEqual(findings, noFindings);
  assert.equal(withoutAnsi(formatReviewMapReport(findings)), "review map: complete");
});

test("a changed file in no tier is named", () => {
  const specDirectory = specFolderWithMap({ 3: "- `src/a.ts` traced the loop\n" });
  const findings = reviewMapFindings(["src/a.ts", "src/ab.ts"], specDirectory);
  assert.deepEqual(findings.unplacedPaths, ["src/ab.ts"]);
  assert.equal(withoutAnsi(formatReviewMapReport(findings)), "review map: in no tier — src/ab.ts");
});

test("a path that only contains a changed path as a substring does not place it", () => {
  const specDirectory = specFolderWithMap({ 4: "- `src/ab.ts` rename\n" });
  assert.deepEqual(reviewMapFindings(["src/b.ts"], specDirectory).unplacedPaths, ["src/b.ts"]);
});

test("a file split by range across tiers is placed and not reported as duplicated", () => {
  const specDirectory = specFolderWithMap({
    1: "- `src/a.ts:40-52` irreversible delete?\n",
    3: "- `src/a.ts:1-39` traced the parser\n",
  });
  assert.deepEqual(reviewMapFindings(["src/a.ts"], specDirectory), noFindings);
});

test("a file in more than one tier without line ranges is named", () => {
  const specDirectory = specFolderWithMap({ 1: "- `src/a.ts` contract change?\n", 4: "- `src/a.ts:3-4` formatting\n" });
  const findings = reviewMapFindings(["src/a.ts"], specDirectory);
  assert.deepEqual(findings.pathsInSeveralTiersWithoutRanges, ["src/a.ts"]);
  assert.match(withoutAnsi(formatReviewMapReport(findings)), /in more than one tier without line ranges — src\/a\.ts/);
});

test("an empty tier file is present, not missing; a missing map file is named", () => {
  const specDirectory = specFolderWithMap({ 4: "- `src/a.ts` rename\n" }, { omit: ["review-coverage.md"] });
  const findings = reviewMapFindings(["src/a.ts"], specDirectory);
  assert.deepEqual(findings.missingMapFiles, ["review-coverage.md"]);
  assert.deepEqual(findings.unplacedPaths, []);
  assert.equal(withoutAnsi(formatReviewMapReport(findings)), "review map: missing review-coverage.md");
});

test("the changed-file list names a rename by its new path and a deletion by its old path, and skips the spec folder", () => {
  const repositoryDirectory = temporaryDirectory();
  const gitHere = (...gitArguments) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: repositoryDirectory, stdio: "pipe" })
      .toString()
      .trim();
  gitHere("init", "--quiet");
  mkdirSync(join(repositoryDirectory, "src"));
  mkdirSync(join(repositoryDirectory, "specs", "0001-x"), { recursive: true });
  writeFileSync(join(repositoryDirectory, "src", "old name.js"), "export const value = 1;\n".repeat(20));
  writeFileSync(join(repositoryDirectory, "src", "gone.js"), "export const gone = true;\n");
  writeFileSync(join(repositoryDirectory, "specs", "0001-x", "requirements.md"), "# R\n");
  gitHere("add", "-A");
  gitHere("commit", "--quiet", "-m", "base");
  const baseSha = gitHere("rev-parse", "HEAD");
  gitHere("mv", "src/old name.js", "src/new name.js");
  gitHere("rm", "--quiet", "src/gone.js");
  writeFileSync(join(repositoryDirectory, "specs", "0001-x", "requirements.md"), "# R changed\n");
  gitHere("commit", "--quiet", "-am", "change");
  assert.deepEqual(
    reviewMapChangedPaths(repositoryDirectory, baseSha, join(repositoryDirectory, "specs", "0001-x")).sort(),
    ["src/gone.js", "src/new name.js"],
  );

  const specDirectory = specFolderWithMap({ 1: "- `src/gone.js` irreversible: is nothing importing it?\n", 4: "- `src/new name.js` rename\n" });
  assert.equal(withoutAnsi(reviewMapReport(specDirectory, () => reviewMapChangedPaths(repositoryDirectory, baseSha))), "review map: in no tier — specs/0001-x/requirements.md");
});

test("the map check never raises: a failure prints as a line", () => {
  const report = reviewMapReport(temporaryDirectory(), () => {
    throw new Error("bad revision");
  });
  assert.equal(withoutAnsi(report), "review map: check failed — bad revision");
});

const tierOneEntries = (entryCount) =>
  Array.from({ length: entryCount }, (_, index) => `- \`src/file${index}.ts:1-5\` question ${index}?`).join("\n") + "\n";

test("tier 1 at its entry cap, or other map files missing, does not halt", () => {
  assert.equal(reviewMapHaltCondition(specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap) })), undefined);
  assert.equal(
    reviewMapHaltCondition(specFolderWithMap({ 1: tierOneEntries(1) }, { omit: ["review-tier-3.md", "review-coverage.md"] })),
    undefined,
  );
});

test("tier 1 over its entry cap halts, naming the count and suggesting a split; resume follows the verdict", () => {
  const specDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 2) });
  const haltCondition = reviewMapHaltCondition(specDirectory);
  assert.equal(haltCondition.haltReason, tierOneCapReason(reviewTierOneEntryCap + 2));
  assert.match(haltCondition.detailLines.join(" "), /split/);
  assert.equal(haltCondition.reviewMustRerun, false);
  assert.deepEqual(reviewMapHaltDecision(specDirectory, "APPROVE"), {
    haltReason: tierOneCapReason(reviewTierOneEntryCap + 2),
    detailLines: haltCondition.detailLines,
    resumeNode: "merge-request",
  });
  const requestChangesDecision = reviewMapHaltDecision(specDirectory, "REQUEST_CHANGES");
  assert.equal(requestChangesDecision.resumeNode, "implement");
  assert.equal(requestChangesDecision.retryContextFileName, "review.md");
});

test("a missing tier 1 file halts and resumes at review", () => {
  const specDirectory = specFolderWithMap({}, { omit: ["review-tier-1.md"] });
  assert.equal(reviewMapHaltCondition(specDirectory).haltReason, "review-tier-1.md is missing");
  const haltDecision = reviewMapHaltDecision(specDirectory, "APPROVE");
  assert.equal(haltDecision.resumeNode, "review");
  assert.equal(haltDecision.retryContextFileName, undefined);
});

function printedLinesOf(runWithConsole) {
  const printedLines = [];
  const originalConsoleLog = console.log;
  console.log = (...printed) => printedLines.push(withoutAnsi(printed.join(" ")));
  try {
    return { result: runWithConsole(), printed: printedLines.join("\n") };
  } finally {
    console.log = originalConsoleLog;
  }
}

test("the review gate halts on a missing verdict before judging the map", () => {
  const specDirectory = specFolderWithMap({ 1: tierOneEntries(7) }, { omit: ["review-tier-1.md"] });
  writeFileSync(join(specDirectory, "review.md"), "# Review\n\nNo verdict written.\n");
  const { result, printed } = printedLinesOf(() => reviewGateBeforeVerdictEdge(specDirectory, " --issue 44"));
  assert.deepEqual(result, { haltOutcome: "halt: review.md has no VERDICT line" });
  assert.match(printed, /devpipe --issue 44 --spec \S+ --from review$/);
});

test("a map halt pre-empts the REQUEST_CHANGES edge and resumes implement with the review as retry context once", () => {
  const specDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: REQUEST_CHANGES\n");
  const { result, printed } = printedLinesOf(() => reviewGateBeforeVerdictEdge(specDirectory, " --issue 44"));
  assert.deepEqual(result, { haltOutcome: `halt: ${tierOneCapReason(reviewTierOneEntryCap + 1)}` });
  assert.match(printed, /devpipe --issue 44 --retry-context review\.md --spec \S+ --from implement$/);
  assert.equal(printed.match(/--retry-context/g).length, 1);
});

test("a map halt that pre-empts the implement edge names the model the edge would have run", () => {
  assert.equal(implementModelAfterPreemptedReviewEdge(sonnetModelIdentifier, sonnetModelIdentifier, false), opusModelIdentifier);
  assert.equal(implementModelAfterPreemptedReviewEdge(opusModelIdentifier, opusModelIdentifier, false), opusModelIdentifier);
  assert.equal(implementModelAfterPreemptedReviewEdge(opusModelIdentifier, opusModelIdentifier, true), opusModelIdentifier);
  assert.equal(implementModelAfterPreemptedReviewEdge(opusModelIdentifier, sonnetModelIdentifier, true), opusModelIdentifier);
  assert.equal(implementModelAfterPreemptedReviewEdge("some-custom-model", "some-custom-model", false), "some-custom-model");

  const implementResumeFlags = ` --issue 44 --implement-model ${opusModelIdentifier}`;
  const requestChangesSpecDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(requestChangesSpecDirectory, "review.md"), "VERDICT: REQUEST_CHANGES\n");
  const requestChangesGate = printedLinesOf(() =>
    reviewGateBeforeVerdictEdge(requestChangesSpecDirectory, ` --issue 44 --implement-model ${sonnetModelIdentifier}`, implementResumeFlags),
  );
  assert.match(
    requestChangesGate.printed,
    new RegExp(`devpipe --issue 44 --implement-model ${opusModelIdentifier} --retry-context review\\.md --spec \\S+ --from implement$`),
  );
  assert.equal(requestChangesGate.printed.match(/--implement-model/g).length, 1);

  const approvedSpecDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(approvedSpecDirectory, "review.md"), "VERDICT: APPROVE\n");
  const approvedGate = printedLinesOf(() => reviewGateBeforeVerdictEdge(approvedSpecDirectory, " --issue 44", implementResumeFlags));
  assert.match(approvedGate.printed, /devpipe --issue 44 --spec \S+ --from merge-request$/);

  const missingTierOneSpecDirectory = specFolderWithMap({}, { omit: ["review-tier-1.md"] });
  writeFileSync(join(missingTierOneSpecDirectory, "review.md"), "VERDICT: REQUEST_CHANGES\n");
  const missingTierOneGate = printedLinesOf(() =>
    reviewGateBeforeVerdictEdge(missingTierOneSpecDirectory, " --issue 44", implementResumeFlags),
  );
  assert.match(missingTierOneGate.printed, /devpipe --issue 44 --spec \S+ --from review$/);
});

test("the implement-resume flags of a map halt keep the issue and name exactly one implement model", () => {
  assert.equal(
    implementResumeFlagsAfterPreemptedReviewEdge("44", sonnetModelIdentifier, sonnetModelIdentifier, false),
    ` --issue 44 --implement-model ${opusModelIdentifier}`,
  );
  assert.equal(
    implementResumeFlagsAfterPreemptedReviewEdge(undefined, opusModelIdentifier, sonnetModelIdentifier, true),
    ` --implement-model ${opusModelIdentifier}`,
  );

  // After an --implement-model override the persistent flags already carry the flag.
  const specDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: REQUEST_CHANGES\n");
  const { printed } = printedLinesOf(() =>
    reviewGateBeforeVerdictEdge(
      specDirectory,
      ` --issue 44 --implement-model ${sonnetModelIdentifier}`,
      implementResumeFlagsAfterPreemptedReviewEdge("44", sonnetModelIdentifier, sonnetModelIdentifier, false),
    ),
  );
  assert.match(printed, new RegExp(`devpipe --issue 44 --implement-model ${opusModelIdentifier} --retry-context review\\.md --spec \\S+ --from implement$`));
  assert.equal(printed.match(/--implement-model/g).length, 1);
});

test("a map halt after APPROVE resumes at merge-request; a clean map passes the verdict to its edge", () => {
  const crowdedSpecDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(crowdedSpecDirectory, "review.md"), "VERDICT: APPROVE\n");
  const { printed } = printedLinesOf(() => reviewGateBeforeVerdictEdge(crowdedSpecDirectory, ""));
  assert.match(printed, /devpipe --spec \S+ --from merge-request$/);
  assert.doesNotMatch(printed, /--retry-context/);

  const cleanSpecDirectory = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap) });
  writeFileSync(join(cleanSpecDirectory, "review.md"), "VERDICT: REQUEST_CHANGES\n");
  const cleanGate = printedLinesOf(() => reviewGateBeforeVerdictEdge(cleanSpecDirectory, ""));
  assert.deepEqual(cleanGate.result, { verdict: "REQUEST_CHANGES" });
  assert.equal(cleanGate.printed, "");
});

test("a map file over the line cap halts; exactly the cap does not", () => {
  const linesOfEntries = (lineCount) => Array.from({ length: lineCount }, (_, index) => `- \`src/f${index}.ts\` rename`).join("\n") + "\n";
  const atCap = specFolderWithMap({}, { coverage: linesOfEntries(specDocumentLineCap) });
  assert.equal(reviewMapHaltCondition(atCap), undefined);
  const overCap = specFolderWithMap({ 4: linesOfEntries(specDocumentLineCap + 5) });
  assert.equal(reviewMapHaltCondition(overCap).haltReason, lineCapReason("review-tier-4.md", specDocumentLineCap + 7));
  const both = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1), 3: linesOfEntries(specDocumentLineCap + 10) });
  assert.equal(reviewMapHaltCondition(both).haltReason, `${tierOneCapReason(reviewTierOneEntryCap + 1)}; ${lineCapReason("review-tier-3.md", specDocumentLineCap + 12)}`);
  assert.equal(reviewMapHaltCondition(both).detailLines.length, 2);
});

test("map files are cap-linted with the spec folder; an archive without them reports nothing new", () => {
  const specDirectory = specFolderWithMap({ 3: Array.from({ length: specDocumentLineCap + 10 }, () => "- `a.ts` traced").join("\n") + "\n" });
  writeFileSync(join(specDirectory, "requirements.md"), "# R\n");
  assert.deepEqual(lintSpecFolder(specDirectory), [{ fileName: "review-tier-3.md", finding: `${specDocumentLineCap + 12} lines, cap is ${specDocumentLineCap}` }]);
  const archivedSpecDirectory = temporaryDirectory();
  writeFileSync(join(archivedSpecDirectory, "requirements.md"), "# R\n");
  writeFileSync(join(archivedSpecDirectory, "review.md"), "VERDICT: APPROVE\n");
  assert.deepEqual(lintSpecFolder(archivedSpecDirectory), []);
});

test("standalone opens review.md with a devpipe note on an AC8 condition, and leaves it alone otherwise", () => {
  const cleanWorkspace = specFolderWithMap({ 1: tierOneEntries(2) });
  writeFileSync(join(cleanWorkspace, "review.md"), "VERDICT: APPROVE\n");
  assert.equal(noteReviewMapConditionInReview(cleanWorkspace), false);
  assert.equal(readFileSync(join(cleanWorkspace, "review.md"), "utf8"), "VERDICT: APPROVE\n");

  const crowdedWorkspace = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(crowdedWorkspace, "review.md"), "VERDICT: APPROVE\n");
  assert.equal(noteReviewMapConditionInReview(crowdedWorkspace), true);
  const notedReview = readFileSync(join(crowdedWorkspace, "review.md"), "utf8");
  assert.match(notedReview, new RegExp(`^devpipe note: ${tierOneCapReason(reviewTierOneEntryCap + 1)} — .*split`));
  assert.match(notedReview, /\nVERDICT: APPROVE\n$/);

  // A re-run whose reviewer edited review.md in place still carries the earlier note.
  writeFileSync(join(crowdedWorkspace, "review-tier-1.md"), tierOneEntries(reviewTierOneEntryCap + 2));
  assert.equal(noteReviewMapConditionInReview(crowdedWorkspace), true);
  const renotedReview = readFileSync(join(crowdedWorkspace, "review.md"), "utf8");
  assert.equal(renotedReview.match(/devpipe note:/g).length, 1);
  assert.match(renotedReview, new RegExp(`^devpipe note: ${tierOneCapReason(reviewTierOneEntryCap + 2)} — .*\n\nVERDICT: APPROVE\n$`));
  writeFileSync(join(crowdedWorkspace, "review-tier-1.md"), tierOneEntries(2));
  assert.equal(noteReviewMapConditionInReview(crowdedWorkspace), false);
  assert.equal(readFileSync(join(crowdedWorkspace, "review.md"), "utf8"), "VERDICT: APPROVE\n");
});

test("the post body is review.md then each present map file under its tier heading", () => {
  const reviewWorkspace = specFolderWithMap({ 1: "- `src/a.ts:1-3` question?\n" }, { omit: ["review-tier-3.md"] });
  writeFileSync(join(reviewWorkspace, "review.md"), "# Review\n\nVERDICT: APPROVE\n");
  const postBody = assembleReviewPostBody(reviewWorkspace);
  assert.equal(
    postBody,
    "# Review\n\nVERDICT: APPROVE\n\n" +
      "## Tier 1 — Must review\n\n- `src/a.ts:1-3` question?\n\n" +
      "## Tier 2 — Verify the assumption\n\n(no entries)\n\n" +
      "## Tier 4 — Safe to skip\n\n(no entries)\n\n" +
      "## Coverage map\n\nAll criteria covered.\n",
  );
});

test("a review made before the map existed posts as review.md alone", () => {
  const reviewWorkspace = temporaryDirectory();
  writeFileSync(join(reviewWorkspace, "review.md"), "VERDICT: APPROVE\n");
  assert.equal(assembleReviewPostBody(reviewWorkspace), "VERDICT: APPROVE\n");
});

test("a post body over the cap is refused with its size, unit and cap; at the cap it passes", () => {
  assert.equal(reviewPostBodyCapUtf16CodeUnits, 65536);
  const postBodyCap = reviewPostBodyCapUtf16CodeUnits;
  assert.equal(reviewPostBodyOverCapMessage("x".repeat(postBodyCap), "/w/post-body.md"), undefined);
  const overCapMessage = reviewPostBodyOverCapMessage("é".repeat(postBodyCap + 1), "/w/post-body.md");
  assert.ok(overCapMessage.includes(`${postBodyCap + 1} UTF-16 code units, cap is ${postBodyCap}`), overCapMessage);
  assert.match(overCapMessage, /\/w\/post-body\.md/);
  // An astral character is two code units: half the cap plus one of them is two over.
  assert.ok(reviewPostBodyOverCapMessage("😀".repeat(postBodyCap / 2 + 1), "/p").includes(`${postBodyCap + 2} UTF-16 code units`));
});

test("a halt on an unread verdict line judges the review map too: its keep-a-fix commands skip the gate", () => {
  const unreadVerdictReview = "# Review\n\nVERDICT: APPROVE — all REQUEST_CHANGES findings are resolved\n";
  const withoutTierOne = specFolderWithMap({}, { omit: ["review-tier-1.md"] });
  writeFileSync(join(withoutTierOne, "review.md"), unreadVerdictReview);
  const missingMap = printedLinesOf(() => reviewGateBeforeVerdictEdge(withoutTierOne, " --issue 44"));
  assert.match(missingMap.printed, /a hand fix cannot be kept: review-tier-1\.md is missing\. .*rerun the review/);
  assert.doesNotMatch(missingMap.printed, /--from (?:merge-request|implement)/);
  assert.match(missingMap.printed, /devpipe --issue 44 --spec \S+ --from review$/);

  const overTierOneCap = specFolderWithMap({ 1: tierOneEntries(reviewTierOneEntryCap + 1) });
  writeFileSync(join(overTierOneCap, "review.md"), unreadVerdictReview);
  const cappedMap = printedLinesOf(() => reviewGateBeforeVerdictEdge(overTierOneCap, " --issue 44"));
  assert.match(cappedMap.printed, /--from merge-request$/m);
  assert.ok(cappedMap.printed.includes(`also accepts the review map as written: ${tierOneCapReason(reviewTierOneEntryCap + 1)}`), cappedMap.printed);
  assert.match(cappedMap.printed, /consider splitting the MR/);
});

test("an unread verdict line is printed with its file and line number, cut at the halt excerpt cap", () => {
  const specDirectory = specFolderWithMap({ 1: tierOneEntries(1) });
  const longVerdictLine = `VERDICT: APPROVE — ${"every finding is resolved, ".repeat(12)}no REQUEST_CHANGES item remains`;
  writeFileSync(join(specDirectory, "review.md"), `# Review\n\nFindings.\n\n${longVerdictLine}\n`);
  const { printed } = printedLinesOf(() => reviewGateBeforeVerdictEdge(specDirectory, ""));
  assert.ok(printed.includes(`review.md:5  ${longVerdictLine.slice(0, 160)}`), printed);
  assert.ok(!printed.includes(longVerdictLine.slice(0, 161)), printed);
});

test("the review map file list is the four tiers and the coverage map", () => {
  assert.deepEqual(reviewMapFileNames, [
    "review-tier-1.md",
    "review-tier-2.md",
    "review-tier-3.md",
    "review-tier-4.md",
    "review-coverage.md",
  ]);
});

test("the review gate names a verdict line it does not read, and how to resume without losing a hand fix", () => {
  const unreadReviews = [
    ["VERDICT: APPROVE — all REQUEST_CHANGES findings are resolved", "halt: review.md has a VERDICT line naming both verdicts or a second marker"],
    ["- VERDICT: APPROVE — clean", "halt: review.md has a VERDICT line that is not read as a verdict"],
    ["- [ ] VERDICT: APPROVE", "halt: review.md has a VERDICT line that is not read as a verdict"],
  ];
  for (const [verdictLine, expectedHaltOutcome] of unreadReviews) {
    const specDirectory = specFolderWithMap({ 1: tierOneEntries(1) });
    writeFileSync(join(specDirectory, "review.md"), `# Review\n\n${verdictLine}\n`);
    const { result, printed } = printedLinesOf(() =>
      reviewGateBeforeVerdictEdge(specDirectory, " --issue 44", " --issue 44 --implement-model claude-opus-5-5"),
    );
    assert.deepEqual(result, { haltOutcome: expectedHaltOutcome });
    assert.ok(printed.includes(`review.md:3  ${verdictLine}`), printed);
    assert.doesNotMatch(printed, /review map/);
    assert.match(printed, /--from review writes a new review and retires this one/);
    assert.match(printed, /APPROVE +devpipe --issue 44 --spec \S+ --from merge-request$/m);
    assert.match(printed, /REQUEST_CHANGES +devpipe --issue 44 --implement-model claude-opus-5-5 --retry-context review\.md --spec \S+ --from implement$/m);
  }
});
