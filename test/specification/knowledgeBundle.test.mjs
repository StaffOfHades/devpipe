import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  finalizeKnowledgeBundle,
  renderSpecsIndex,
  splitFrontmatter,
  stampSummaryFrontmatter,
  summaryIndexEntry,
} from "../../dist/specification/knowledgeBundle.js";

const stamp = { generatedAt: "2026-10-29T10:00:00.000Z", issueReference: "#12" };

test("stamp adds type, title from the heading, provenance and sources to a bare summary", () => {
  const stamped = stampSummaryFrontmatter("# Add clamp\n\nGoal: clamp values.\n", stamp);
  const { frontmatterLines, body } = splitFrontmatter(stamped);
  assert.deepEqual(frontmatterLines, [
    "type: feature-summary",
    'title: "Add clamp"',
    "generated:",
    "  by: devpipe/merge-request",
    '  at: "2026-10-29T10:00:00.000Z"',
    "sources:",
    '  - "#12"',
  ]);
  assert.equal(body, "# Add clamp\n\nGoal: clamp values.\n");
});

test("stamp keeps the model's frontmatter verbatim and only appends what is missing", () => {
  const authored = "---\ntype: feature-summary\ntitle: \"Clamp: v2\"\ndescription: one line\ntags: [math, api]\n---\n# Clamp\n";
  const stamped = stampSummaryFrontmatter(authored, { generatedAt: stamp.generatedAt });
  const { frontmatterLines } = splitFrontmatter(stamped);
  assert.deepEqual(frontmatterLines.slice(0, 4), ["type: feature-summary", 'title: "Clamp: v2"', "description: one line", "tags: [math, api]"]);
  assert.ok(frontmatterLines.includes("generated:"));
  assert.ok(!frontmatterLines.some((line) => line.startsWith("sources")));
  assert.equal(stampSummaryFrontmatter(stamped, { generatedAt: "later" }), stamped);
});

test("index entries read title and description from frontmatter, falling back to the heading", () => {
  assert.deepEqual(summaryIndexEntry("0001-a.md", '---\ntype: x\ntitle: "A: thing"\ndescription: does a\n---\n# A\n'), {
    fileName: "0001-a.md",
    title: "A: thing",
    description: "does a",
  });
  assert.deepEqual(summaryIndexEntry("0002-b.md", "# B heading\n"), { fileName: "0002-b.md", title: "B heading", description: undefined });
  assert.match(renderSpecsIndex([summaryIndexEntry("0002-b.md", "# B\n"), summaryIndexEntry("0001-a.md", "# A\n")]), /okf_version: "0\.2"[\s\S]*- \[A\]\(\.\/0001-a\.md\)\n- \[B\]\(\.\/0002-b\.md\)/);
});

test("finalize stamps the summary, writes the index, and commits both to the project repo", () => {
  const repository = mkdtempSync(join(tmpdir(), "devpipe-bundle-"));
  const git = (...gitArguments) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: repository, stdio: "pipe" }).toString();
  git("init", "-q");
  mkdirSync(join(repository, "specs", "0003-clamp"), { recursive: true });
  writeFileSync(join(repository, "specs", "0003-clamp.md"), "---\ntype: feature-summary\ndescription: clamps\n---\n# Clamp values\n");
  git("add", "-A");
  git("commit", "-qm", "agent(merge-request): checkpoint specs/0003-clamp.md");

  const outcome = finalizeKnowledgeBundle(repository, "0003-clamp", "#7", stamp.generatedAt);
  assert.deepEqual(outcome, { summaryStamped: true, indexRefreshed: true, committed: true });
  assert.match(readFileSync(join(repository, "specs", "0003-clamp.md"), "utf8"), /title: "Clamp values"[\s\S]*sources:\n  - "#7"/);
  assert.match(readFileSync(join(repository, "specs", "index.md"), "utf8"), /- \[Clamp values\]\(\.\/0003-clamp\.md\) — clamps/);
  assert.equal(git("status", "--porcelain").trim(), "");
  assert.match(git("log", "-1", "--format=%s"), /stamp summary frontmatter/);
  assert.deepEqual(finalizeKnowledgeBundle(repository, "0003-clamp", "#7", stamp.generatedAt), {
    summaryStamped: false,
    indexRefreshed: false,
    committed: false,
  });
});

// finalize rewrites the index whenever its text differs from the rendering, so a hand edit
// to the committed intro would be reverted by the next run's merge request.
test("the committed specs index opens with the intro the renderer writes", () => {
  const committedIndex = readFileSync(new URL("../../specs/index.md", import.meta.url), "utf8");
  assert.ok(committedIndex.startsWith(renderSpecsIndex([]).trimEnd()));
});
