import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderSpecsIndex, summaryFileNamePattern, summaryIndexEntry } from "../../dist/specification/knowledgeBundle.js";

const specsRoot = fileURLToPath(new URL("../../specs", import.meta.url));

// finalize rewrites the index whenever its text differs from the rendering, so a hand-written
// intro or entry that disagrees with the summaries' frontmatter would come back as an
// unrelated index rewrite in the next run's merge request.
test("the committed specs index is what the renderer writes from the committed summaries", () => {
  const entries = readdirSync(specsRoot)
    .filter((fileName) => summaryFileNamePattern.test(fileName))
    .map((fileName) => summaryIndexEntry(fileName, readFileSync(join(specsRoot, fileName), "utf8")));
  assert.equal(
    readFileSync(join(specsRoot, "index.md"), "utf8"),
    renderSpecsIndex(entries),
    "specs/index.md differs from this branch's rendering. If a devpipe run rewrote it, the installed release renders the old shape: " +
      "restore the index, and run `npm run release` once the renderer change is merged",
  );
});
