import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  promptDocumentDirectory as documentDirectory,
  everyAgentStagePrompt,
  promptReviewWorkspace as reviewWorkspace,
  promptSpecDirectory as specDirectory,
} from "../helpers/stagePrompts.mjs";

const stagesModulePath = "../../dist/stage/stages.js";
const stageSkillsModulePath = "../../dist/stage/stageSkills.js";
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

test("the observations instruction names the observations skill and the working folder's observations.md", async () => {
  const { observationsInstruction } = await import(stagesModulePath);
  for (const workingFolder of [specDirectory, reviewWorkspace, documentDirectory]) {
    const instructionText = observationsInstruction(workingFolder);
    assert.match(instructionText, /observations skill/, workingFolder);
    assert.ok(instructionText.includes(`${workingFolder}/observations.md`), instructionText);
  }
});

test("every agent stage's prompt carries the observations instruction for its own working folder", async () => {
  const { observationsInstruction } = await import(stagesModulePath);
  for (const [promptName, workingFolder, promptText] of await everyAgentStagePrompt()) {
    assert.ok(promptText.includes(observationsInstruction(workingFolder)), `${promptName} lacks the line for ${workingFolder}`);
  }
});

test("the stage-facing observation rules ship as a bundled skill that every run installs", async () => {
  const { installStageSkills } = await import(stageSkillsModulePath);
  const bundledSkillPath = join(repositoryRoot, ".claude", "skills", "observations", "SKILL.md");
  assert.ok(existsSync(bundledSkillPath), "no bundled observations skill");
  assert.match(readFileSync(bundledSkillPath, "utf8"), /observations\.md/);

  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-observations-skill-"));
  const git = (...gitArguments) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], {
      cwd: repositoryDirectory,
      stdio: "pipe",
    }).toString();
  git("init", "-q");
  writeFileSync(join(repositoryDirectory, "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");

  const installation = installStageSkills(repositoryDirectory);

  assert.ok(installation.installedSkillNames.includes("observations"), JSON.stringify(installation.installedSkillNames));
  assert.ok(existsSync(join(repositoryDirectory, ".claude", "skills", "observations", "SKILL.md")));
  assert.equal(git("status", "--porcelain").trim(), "");
});
