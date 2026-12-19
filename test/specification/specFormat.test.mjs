import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSpecFormatFinding, lintSpecFolder } from "../../dist/specification/specLint.js";
import {
  parseSpecFormatVersion,
  specDocumentLineCap,
  specFormatStampLines,
  specFormatVersion,
} from "../../dist/specification/specFormat.js";

function specFolder(files) {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-spec-format-test-"));
  for (const [fileName, content] of Object.entries(files)) writeFileSync(join(specDirectory, fileName), content);
  return specDirectory;
}

const cleanRequirements = "# 0002 — Thing\n\n## Decisions\n\nDECIDED: thing — because\n\n## Open questions\n\nOPEN: which colour?\nDECIDED: blue — owner said so\n";

test("stamp lines carry the current format version and a devpipe commit; the version parses back", () => {
  const stamp = specFormatStampLines();
  assert.match(stamp, new RegExp(`^SPEC-FORMAT: ${specFormatVersion}\\nDEVPIPE-COMMIT: ([0-9a-f]{7,}|unknown)\\n$`));
  assert.equal(parseSpecFormatVersion(`BASE-COMMIT: 0123abcd\n${stamp}`), specFormatVersion);
  assert.equal(parseSpecFormatVersion("BASE-COMMIT: 0123abcd\n"), undefined);
  assert.equal(parseSpecFormatVersion("SPEC-FORMAT: one\n"), undefined);
});

test("a well-formed spec folder lints clean", () => {
  const specDirectory = specFolder({
    "requirements.md": cleanRequirements,
    "solution.md": "# Solution\n\nDECIDED: solution robust — it dominates\n",
    "review.md": "# Review\n\nNo findings.\n\nVERDICT: APPROVE\n",
    "merge-request.md": "# Add thing\n\nbody\n",
    "publish.md": "# Publish\n\nMR: https://example/pull/1\n",
  });
  assert.deepEqual(lintSpecFolder(specDirectory), []);
});

test("lint reports the mechanical rules: cap, code fences, malformed markers, unresolved OPEN, verdict count, MR title", () => {
  const specDirectory = specFolder({
    "requirements.md": `# Reqs\n\nDECIDED (2026-10-30): dated — drifted\nOPEN - no colon\n\nOPEN: unanswered?\n\n## Later\n\nDECIDED: elsewhere — does not count\n`,
    "research.md": `# Research\n\n${"line\n".repeat(specDocumentLineCap + 5)}`,
    "solution.md": "# Solution\n\n```ts\nconst x = 1;\n```\n\nOPENING remarks are fine\nDECIDEDLY not a marker\n",
    "review.md": "# Review\n\nVERDICT: APPROVE\nVERDICT: REQUEST_CHANGES\n",
    "merge-request.md": "Add thing\n\nbody without a title line\n",
  });
  const findings = lintSpecFolder(specDirectory).map(formatSpecFormatFinding);
  assert.deepEqual(findings, [
    "requirements.md — malformed marker line: DECIDED (2026-10-30): dated — drifted",
    "requirements.md — malformed marker line: OPEN - no colon",
    "requirements.md — unresolved OPEN: unanswered?",
    `research.md — ${specDocumentLineCap + 7} lines, cap is ${specDocumentLineCap}`,
    "solution.md — contains a fenced code block",
    "review.md — 2 VERDICT: lines",
    "merge-request.md — no '# ' title line",
  ]);
});

test("lint flags a missing requirements.md and a review without a verdict", () => {
  const specDirectory = specFolder({ "review.md": "# Review\n\nLooks fine.\n" });
  assert.deepEqual(lintSpecFolder(specDirectory).map(formatSpecFormatFinding), [
    "requirements.md — missing",
    "review.md — no VERDICT: line",
  ]);
});

test("lint names a verdict line the gate does not read, once", () => {
  const findingsFor = (reviewDocument) =>
    lintSpecFolder(specFolder({ "requirements.md": cleanRequirements, "review.md": reviewDocument })).map(formatSpecFormatFinding);
  assert.deepEqual(findingsFor("# Review\n\nVERDICT: APPROVE — OPEN: one nit left\n"), [
    "review.md — VERDICT: line names both verdicts or a second marker: VERDICT: APPROVE — OPEN: one nit left",
  ]);
  assert.deepEqual(findingsFor("# Review\n\n- VERDICT: APPROVE — clean\n"), [
    "review.md — VERDICT: line not read as a verdict: - VERDICT: APPROVE — clean",
  ]);
  assert.deepEqual(findingsFor("# Review\n\n1. VERDICT: APPROVE was the wrong call last round\n\nVERDICT: REQUEST_CHANGES\n"), []);
});
