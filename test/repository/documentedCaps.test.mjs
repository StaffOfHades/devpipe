import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { maximumReviewIterations, maximumValidationRetries } from "../../dist/pipeline/nodes.js";
import { reviewTierOneEntryCap } from "../../dist/specification/specFileNames.js";
import { specDocumentLineCap } from "../../dist/specification/specFormat.js";
import { ticketSummaryPercentLimit } from "../../dist/routing/ticketSummary.js";
import { summaryTriggerCharacterCount } from "../../dist/tracker/tracker.js";
import { maximumRecordedRemoteLinks } from "../../dist/tracker/ticketContext.js";

// Markdown cannot import a constant, so the sentences that restate one are checked against it:
// a cap changed in code fails here until every document that names it says the same number.
const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));
const documentText = (...pathParts) => readFileSync(join(devpipeRoot, ...pathParts), "utf8").replace(/\s+/g, " ");

const documentedCaps = [
  [[".claude", "skills", "spec-authoring", "SKILL.md"], `Hard cap ${specDocumentLineCap} lines per document`],
  [["AGENTS.md"], `a map file over ${specDocumentLineCap} lines`],
  [["AGENTS.md"], `${reviewTierOneEntryCap + 1}+ tier 1 entries`],
  [["AGENTS.md"], `exceed ${summaryTriggerCharacterCount} characters; ${ticketSummaryPercentLimit}% length limit`],
  [["AGENTS.md"], `Validation retries and review iterations are each capped at ${maximumValidationRetries}.`],
  [["AGENTS.md"], `Validation retries and review iterations are each capped at ${maximumReviewIterations}.`],
  [["README.md"], `a map over ${specDocumentLineCap} lines`],
  [["README.md"], `${reviewTierOneEntryCap + 1} or more tier 1 entries`],
  [["README.md"], `at most ${maximumRecordedRemoteLinks} remote links`],
  [["README.md"], `together are over ${summaryTriggerCharacterCount} characters`],
  [["README.md"], `A summary over ${ticketSummaryPercentLimit}% of its input`],
];

test("every document sentence that restates a cap states the constant's value", () => {
  for (const [pathParts, expectedSentence] of documentedCaps) {
    assert.ok(documentText(...pathParts).includes(expectedSentence), `${pathParts.join("/")} does not say "${expectedSentence}"`);
  }
});
