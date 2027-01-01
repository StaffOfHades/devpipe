import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Agent Skills specification (agentskills.io/specification): name 1-64 chars of
// [a-z0-9-], no leading/trailing/double hyphen, matching the directory; description
// 1-1024 chars. A prompt edit must not break skill loading silently.
const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));
const skillRoots = [join(devpipeRoot, ".claude", "skills"), join(devpipeRoot, "skills")];
const skillDirectories = skillRoots.flatMap((root) =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name)),
);

function frontmatterField(skillText, fieldName) {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skillText)?.[1] ?? "";
  return new RegExp(`^${fieldName}:\\s*(.+)$`, "m").exec(frontmatter)?.[1]?.trim();
}

test("every bundled skill conforms to the Agent Skills specification", () => {
  assert.ok(skillDirectories.length >= 3);
  for (const skillDirectory of skillDirectories) {
    const skillText = readFileSync(join(skillDirectory, "SKILL.md"), "utf8");
    const name = frontmatterField(skillText, "name");
    const description = frontmatterField(skillText, "description");
    assert.equal(name, basename(skillDirectory), `${skillDirectory}: name must match the directory`);
    assert.match(name, /^(?!-)(?!.*--)[a-z0-9-]{1,64}(?<!-)$/, `${skillDirectory}: invalid name`);
    assert.ok(
      description && description.length >= 1 && description.length <= 1024,
      `${skillDirectory}: description missing or over 1024 chars`,
    );
    assert.ok(skillText.split("\n").length <= 500, `${skillDirectory}: SKILL.md over 500 lines`);
  }
});

// A fixture's tracked copy of a stage skill wins over devpipe's bundled one (src/stage/stageSkills.ts),
// so a vendored copy silently pins evals to a stale skill and no skill edit is ever measured.
test("eval fixtures do not vendor devpipe's stage skills", () => {
  const fixturesRoot = join(devpipeRoot, "evals", "fixtures");
  for (const fixtureName of readdirSync(fixturesRoot)) {
    for (const stageSkillName of ["spec-authoring", "code-search"]) {
      assert.ok(
        !existsSync(join(fixturesRoot, fixtureName, ".claude", "skills", stageSkillName)),
        `${fixtureName} vendors ${stageSkillName}`,
      );
    }
  }
});
