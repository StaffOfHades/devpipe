import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lintExpectationFindings } from "../../dist/commands/evals.js";
import { stageEndFormatLintReport } from "../../dist/pipeline/agentNode.js";
import { changedSpecDocuments, lintSpecFolder, snapshotSpecDocuments } from "../../dist/specification/specLint.js";
import { specDocumentLineCap } from "../../dist/specification/specFormat.js";
import { formatStageLintReport } from "../../dist/specification/specLintReport.js";

const withoutAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

function specFolder(files) {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-stage-lint-test-"));
  for (const [fileName, content] of Object.entries(files)) writeFileSync(join(specDirectory, fileName), content);
  return specDirectory;
}

const cleanRequirements = "# 0002 — Thing\n\n## Decisions\n\nDECIDED: thing — because\n";
const cleanRequirementsLineCount = cleanRequirements.trimEnd().split("\n").length;
const fencedResearch = "# Research\n\n```\n$ npm test\nok\n```\n";

test("stage-end lint prints format: none for a clean folder", () => {
  const specDirectory = specFolder({ "requirements.md": cleanRequirements });
  const snapshotBefore = snapshotSpecDocuments(specDirectory);
  writeFileSync(join(specDirectory, "research.md"), "# Research\n\n- src/a.ts:1 — entry point\n");
  assert.equal(withoutAnsi(stageEndFormatLintReport(specDirectory, snapshotBefore)), "format: none");
});

test("stage-end lint spells out the stage's own findings and condenses earlier drift", () => {
  const specDirectory = specFolder({
    "requirements.md": `# Reqs\n\n${"line\n".repeat(specDocumentLineCap + 5)}DECIDED (2026-10-30): dated\n`,
  });
  const snapshotBefore = snapshotSpecDocuments(specDirectory);
  writeFileSync(join(specDirectory, "research.md"), fencedResearch);
  assert.deepEqual(changedSpecDocuments(snapshotBefore, specDirectory), ["research.md"]);
  assert.deepEqual(withoutAnsi(stageEndFormatLintReport(specDirectory, snapshotBefore)).split("\n"), [
    "format: research.md — contains a fenced code block",
    "format: 2 earlier findings in requirements.md",
  ]);
});

test("a stage amending an earlier document owns that document's findings (solution growing requirements.md)", () => {
  const specDirectory = specFolder({ "requirements.md": cleanRequirements });
  const snapshotBefore = snapshotSpecDocuments(specDirectory);
  writeFileSync(join(specDirectory, "requirements.md"), `${cleanRequirements}${"amended\n".repeat(specDocumentLineCap)}`);
  writeFileSync(join(specDirectory, "solution.md"), "# Solution\n\nDECIDED: solution robust — dominates\n");
  assert.deepEqual(withoutAnsi(stageEndFormatLintReport(specDirectory, snapshotBefore)).split("\n"), [
    `format: requirements.md — ${specDocumentLineCap + cleanRequirementsLineCount} lines, cap is ${specDocumentLineCap}`,
  ]);
});

test("a stage that touched nothing reprints only the condensed earlier line", () => {
  const specDirectory = specFolder({ "research.md": fencedResearch });
  const snapshotBefore = snapshotSpecDocuments(specDirectory);
  assert.deepEqual(withoutAnsi(stageEndFormatLintReport(specDirectory, snapshotBefore)).split("\n"), [
    "format: 2 earlier findings in requirements.md, research.md",
  ]);
});

test("stage-end lint never throws: an unreadable document prints a failure line instead", () => {
  const specDirectory = specFolder({ "requirements.md": cleanRequirements });
  const snapshotBefore = snapshotSpecDocuments(specDirectory);
  mkdirSync(join(specDirectory, "research.md"));
  assert.match(withoutAnsi(stageEndFormatLintReport(specDirectory, snapshotBefore)), /^format: lint failed — /);
});

test("lint report formatter: singular earlier finding, own findings first", () => {
  const findings = [
    { fileName: "requirements.md", finding: "unresolved OPEN: which?" },
    { fileName: "review.md", finding: "no VERDICT: line" },
  ];
  assert.deepEqual(withoutAnsi(formatStageLintReport(findings, ["review.md"])).split("\n"), [
    "format: review.md — no VERDICT: line",
    "format: 1 earlier finding in requirements.md",
  ]);
  assert.equal(withoutAnsi(formatStageLintReport([], ["review.md"])), "format: none");
});

test("expectedLintClean scoring: unset is not scored, clean scores empty, drift and no run log are findings", () => {
  const cleanDirectory = specFolder({ "requirements.md": cleanRequirements });
  const driftedDirectory = specFolder({ "requirements.md": cleanRequirements, "review.md": fencedResearch });
  assert.equal(lintExpectationFindings(driftedDirectory, undefined), null);
  assert.equal(lintExpectationFindings(driftedDirectory, false), null);
  assert.deepEqual(lintExpectationFindings(cleanDirectory, true), []);
  assert.deepEqual(lintExpectationFindings(driftedDirectory, true), [
    "review.md — contains a fenced code block",
    "review.md — no VERDICT: line",
  ]);
  assert.equal(lintExpectationFindings(undefined, true).length, 1);
  // A tolerated prefix drops only the finding it names; the lint stays unscored without the expectation.
  assert.deepEqual(lintExpectationFindings(driftedDirectory, true, ["review.md — no VERDICT"]), ["review.md — contains a fenced code block"]);
  assert.equal(lintExpectationFindings(driftedDirectory, undefined, ["review.md"]), null);
});

test("the seeded calculator spec folder the format evals start from lints clean", () => {
  const fixtureSpecDirectory = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "evals",
    "fixtures",
    "calculator",
    "specs",
    "0001-add-clamp-function",
  );
  assert.deepEqual(lintSpecFolder(fixtureSpecDirectory), []);
});
