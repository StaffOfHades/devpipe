import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBaseCommitSha } from "../../dist/pipeline/baseCommit.js";

test("parseBaseCommitSha reads the BASE-COMMIT marker and rejects anything else", () => {
  assert.equal(parseBaseCommitSha("BASE-COMMIT: 0123abcd\n"), "0123abcd");
  assert.equal(
    parseBaseCommitSha("# notes\n\nBASE-COMMIT: 0123abcd0123abcd0123abcd0123abcd0123abcd\n"),
    "0123abcd0123abcd0123abcd0123abcd0123abcd",
  );
  assert.equal(parseBaseCommitSha("BASE-COMMIT: not-a-sha\n"), undefined);
  assert.equal(parseBaseCommitSha(""), undefined);
});
