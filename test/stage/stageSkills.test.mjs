import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installStageSkills } from "../../dist/stage/stageSkills.js";

const git = (directory, ...gitArguments) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: directory, stdio: "pipe" }).toString();

function freshRepository() {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-skills-"));
  git(repositoryDirectory, "init", "-q");
  writeFileSync(join(repositoryDirectory, "README.md"), "x\n");
  git(repositoryDirectory, "add", "-A");
  git(repositoryDirectory, "commit", "-q", "-m", "init");
  return repositoryDirectory;
}

const skillFile = (repositoryDirectory, skillName) => join(repositoryDirectory, ".claude", "skills", skillName, "SKILL.md");

test("installs every stage skill into a repo that has none, invisible to git status", () => {
  const repositoryDirectory = freshRepository();
  const installation = installStageSkills(repositoryDirectory);
  assert.deepEqual(installation.installedSkillNames, ["spec-authoring", "code-search", "observations"]);
  assert.ok(existsSync(skillFile(repositoryDirectory, "spec-authoring")));
  assert.equal(git(repositoryDirectory, "status", "--porcelain").trim(), "");
});

test("a tracked skill of the same name is the repo's and is left untouched", () => {
  const repositoryDirectory = freshRepository();
  mkdirSync(join(repositoryDirectory, ".claude", "skills", "spec-authoring"), { recursive: true });
  writeFileSync(skillFile(repositoryDirectory, "spec-authoring"), "repo version\n");
  git(repositoryDirectory, "add", "-A");
  git(repositoryDirectory, "commit", "-q", "-m", "skill");
  const installation = installStageSkills(repositoryDirectory);
  assert.deepEqual(installation.repositoryOwnedSkillNames, ["spec-authoring"]);
  assert.deepEqual(installation.installedSkillNames, ["code-search", "observations"]);
  assert.equal(readFileSync(skillFile(repositoryDirectory, "spec-authoring"), "utf8"), "repo version\n");
});

test("an untracked skill without devpipe's marker is the developer's work and is never overwritten", () => {
  const repositoryDirectory = freshRepository();
  mkdirSync(join(repositoryDirectory, ".claude", "skills", "code-search"), { recursive: true });
  writeFileSync(skillFile(repositoryDirectory, "code-search"), "uncommitted draft\n");
  installStageSkills(repositoryDirectory);
  assert.equal(readFileSync(skillFile(repositoryDirectory, "code-search"), "utf8"), "uncommitted draft\n");
});

test("a marked copy is refreshed to the bundled version on the next run", () => {
  const repositoryDirectory = freshRepository();
  installStageSkills(repositoryDirectory);
  writeFileSync(skillFile(repositoryDirectory, "spec-authoring"), "stale\n");
  installStageSkills(repositoryDirectory);
  assert.notEqual(readFileSync(skillFile(repositoryDirectory, "spec-authoring"), "utf8"), "stale\n");
});
