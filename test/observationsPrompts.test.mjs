import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const stagesModulePath = "../dist/stages.js";
const reviewModulePath = "../dist/review.js";
const stageSkillsModulePath = "../dist/stageSkills.js";
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

const specDirectory = "specs/0042-thing";
const reviewWorkspace = "/home/me/.devpipe/reviews/repo-1234abcd/mr-7";
const documentDirectory = "/home/me/docs/roadmap";
const tddPromptContext = { detectedTestFrameworks: ["node:test"] };

// Every prompt an agent stage starts from, with the working folder its observations.md lives in.
async function everyAgentStagePrompt() {
  const { pipelineStages } = await import(stagesModulePath);
  const { buildStandaloneReviewPrompt } = await import(reviewModulePath);
  const stageByName = (stageName) => pipelineStages.find((stageDefinition) => stageDefinition.stageName === stageName);
  return [
    ["plan buildPrompt", specDirectory, stageByName("plan").buildPrompt(specDirectory, "task")],
    ["plan buildRetryPrompt", specDirectory, stageByName("plan").buildRetryPrompt(specDirectory, "web-research.md")],
    ["plan buildInteractivePrompt", specDirectory, stageByName("plan").buildInteractivePrompt(specDirectory, "task")],
    ["research buildPrompt", specDirectory, stageByName("research").buildPrompt(specDirectory, "task")],
    ["research buildRetryPrompt", specDirectory, stageByName("research").buildRetryPrompt(specDirectory, "web-research.md")],
    ["web-research buildPrompt", specDirectory, stageByName("web-research").buildPrompt(specDirectory, "- NEEDS-WEB: x?")],
    ["solution buildPrompt", specDirectory, stageByName("solution").buildPrompt(specDirectory, "task")],
    ["solution buildInteractivePrompt", specDirectory, stageByName("solution").buildInteractivePrompt(specDirectory, "task")],
    ["tdd buildPrompt", specDirectory, stageByName("tdd").buildPrompt(specDirectory, "task", undefined, tddPromptContext)],
    ["tdd buildInteractivePrompt", specDirectory, stageByName("tdd").buildInteractivePrompt(specDirectory, "task", tddPromptContext)],
    ["implement buildPrompt", specDirectory, stageByName("implement").buildPrompt(specDirectory, "task")],
    ["implement buildRetryPrompt", specDirectory, stageByName("implement").buildRetryPrompt(specDirectory, "review.md")],
    ["review buildPrompt", specDirectory, stageByName("review").buildPrompt(specDirectory, "task", "0123abcd")],
    ["merge-request buildPrompt", specDirectory, stageByName("merge-request").buildPrompt(specDirectory, "task")],
    ["tickets buildPrompt", documentDirectory, stageByName("tickets").buildPrompt(documentDirectory, `${documentDirectory}/plan.md`)],
    [
      "tickets buildInteractivePrompt",
      documentDirectory,
      stageByName("tickets").buildInteractivePrompt(documentDirectory, `${documentDirectory}/plan.md`),
    ],
    ["standalone review", reviewWorkspace, buildStandaloneReviewPrompt(reviewWorkspace, "origin/main", false)],
  ];
}

test("the observations instruction names the observations skill and the working folder's observations.md", { todo: true }, async () => {
  const { observationsInstruction } = await import(stagesModulePath);
  for (const workingFolder of [specDirectory, reviewWorkspace, documentDirectory]) {
    const instructionText = observationsInstruction(workingFolder);
    assert.match(instructionText, /observations skill/, workingFolder);
    assert.ok(instructionText.includes(`${workingFolder}/observations.md`), instructionText);
  }
});

test("every agent stage's prompt carries the observations instruction for its own working folder", { todo: true }, async () => {
  const { observationsInstruction } = await import(stagesModulePath);
  for (const [promptName, workingFolder, promptText] of await everyAgentStagePrompt()) {
    assert.ok(promptText.includes(observationsInstruction(workingFolder)), `${promptName} lacks the line for ${workingFolder}`);
  }
});

test("the stage-facing observation rules ship as a bundled skill that every run installs", { todo: true }, async () => {
  const { installStageSkills } = await import(stageSkillsModulePath);
  const bundledSkillPath = join(repositoryRoot, ".claude", "skills", "observations", "SKILL.md");
  assert.ok(existsSync(bundledSkillPath), "no bundled observations skill");
  assert.match(readFileSync(bundledSkillPath, "utf8"), /observations\.md/);

  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-observations-skill-"));
  const git = (...gitArguments) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...gitArguments], { cwd: repositoryDirectory, stdio: "pipe" }).toString();
  git("init", "-q");
  writeFileSync(join(repositoryDirectory, "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");

  const installation = installStageSkills(repositoryDirectory);

  assert.ok(installation.installedSkillNames.includes("observations"), JSON.stringify(installation.installedSkillNames));
  assert.ok(existsSync(join(repositoryDirectory, ".claude", "skills", "observations", "SKILL.md")));
  assert.equal(git("status", "--porcelain").trim(), "");
});
