import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewMapFileNames } from "../../dist/specification/specFileNames.js";
import { specDocumentLineCap } from "../../dist/specification/specFormat.js";
import { pipelineStages } from "../../dist/stage/stages.js";

const specDirectory = "specs/0042-thing";
const stageByName = (stageName) => pipelineStages.find((stageDefinition) => stageDefinition.stageName === stageName);

// Every prompt that asks a pipeline stage to write a working spec document (specs/0020).
const specWritingPrompts = [
  ["plan buildPrompt", stageByName("plan").buildPrompt(specDirectory, "task")],
  ["plan buildRetryPrompt", stageByName("plan").buildRetryPrompt(specDirectory, "web-research.md")],
  ["plan buildInteractivePrompt", stageByName("plan").buildInteractivePrompt(specDirectory, "task")],
  ["research buildPrompt", stageByName("research").buildPrompt(specDirectory, "task")],
  ["research buildRetryPrompt", stageByName("research").buildRetryPrompt(specDirectory, "web-research.md")],
  ["web-research buildPrompt", stageByName("web-research").buildPrompt(specDirectory, "- NEEDS-WEB: x?")],
  ["solution buildPrompt", stageByName("solution").buildPrompt(specDirectory, "task")],
  ["solution buildInteractivePrompt", stageByName("solution").buildInteractivePrompt(specDirectory, "task")],
  ["tdd buildPrompt", stageByName("tdd").buildPrompt(specDirectory, "task", undefined, { detectedTestFrameworks: ["node:test"] })],
  ["tdd buildInteractivePrompt", stageByName("tdd").buildInteractivePrompt(specDirectory, "task", { detectedTestFrameworks: ["node:test"] })],
  ["implement buildPrompt", stageByName("implement").buildPrompt(specDirectory, "task")],
  ["implement buildRetryPrompt", stageByName("implement").buildRetryPrompt(specDirectory, "review.md")],
  ["review buildPrompt", stageByName("review").buildPrompt(specDirectory, "task", "0123abcd")],
];

test("every spec-writing prompt names the spec-authoring skill and the line cap", () => {
  for (const [promptName, promptText] of specWritingPrompts) {
    assert.match(promptText, /spec-authoring skill/, `${promptName} does not name the skill`);
    assert.match(promptText, new RegExp(`under ${specDocumentLineCap} lines`, "i"), `${promptName} does not state the cap`);
  }
});

test("no stage prompt still asks for the old 100-line cap", () => {
  for (const [promptName, promptText] of specWritingPrompts) {
    assert.doesNotMatch(promptText, /100 lines/, promptName);
  }
});

test("solution prompts keep requirements.md under its cap after an amendment", () => {
  for (const promptName of ["solution buildPrompt", "solution buildInteractivePrompt"]) {
    const promptText = specWritingPrompts.find(([name]) => name === promptName)[1];
    assert.ok(promptText.includes(`amend requirements.md, it stays under its ${specDocumentLineCap}-line cap`), promptName);
  }
});

test("implement prompts describe a decision log, never a running log", () => {
  const implementSystemPrompt = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts", "implement.md"),
    "utf8",
  );
  const implementPrompts = [
    ...specWritingPrompts.filter(([promptName]) => promptName.startsWith("implement")),
    ["prompts/implement.md", implementSystemPrompt],
  ];
  for (const [promptName, promptText] of implementPrompts) {
    assert.doesNotMatch(promptText, /running log|append|as you go/i, promptName);
    assert.match(promptText, /decision log/, promptName);
    assert.match(promptText, /DECIDED: line/, promptName);
  }
  const retryPrompt = stageByName("implement").buildRetryPrompt(specDirectory, "review.md");
  assert.match(retryPrompt, /in place/);
  assert.match(retryPrompt, /superseding/);
});

test("the review asks for every map file, each under the cap, beside review.md", async () => {
  const { reviewMapInstruction } = await import("../../dist/stage/stages.js");
  const reviewPrompt = stageByName("review").buildPrompt(specDirectory, "task", "0123abcd");
  assert.ok(reviewPrompt.includes(reviewMapInstruction(specDirectory)));
  assert.equal(reviewMapFileNames.length, 5);
  for (const fileName of reviewMapFileNames) {
    assert.ok(reviewPrompt.includes(`${specDirectory}/${fileName}`), fileName);
  }
  assert.match(reviewMapInstruction(specDirectory), /even when it has no entries/);
  assert.ok(reviewMapInstruction(specDirectory).includes(`under ${specDocumentLineCap} lines`));
});

test("the merge-request stage reads tiers 1 and 2 and is told to name areas, never copy entries", () => {
  const mergeRequestPrompt = stageByName("merge-request").buildPrompt(specDirectory, "task");
  assert.match(mergeRequestPrompt, /review-tier-1\.md and review-tier-2\.md if they exist/);
  assert.match(stageByName("merge-request").systemPrompt, /"Where to look"/);
  assert.match(stageByName("merge-request").systemPrompt, /never copy the entries/);
});

test("AC5: implement names plan.md and tdd's files only when plan.md exists", () => {
  const runSpecDirectory = mkdtempSync(join(tmpdir(), "devpipe-stages-test-"));
  const implementStage = stageByName("implement");
  const tddPromptContext = { tddFilePaths: ["test/average.test.js"] };
  const promptsWithoutPlan = [
    implementStage.buildPrompt(runSpecDirectory, "task", undefined, tddPromptContext),
    implementStage.buildRetryPrompt(runSpecDirectory, "validation.md", tddPromptContext),
  ];
  for (const promptText of promptsWithoutPlan) assert.doesNotMatch(promptText, /plan\.md|tdd/);
  assert.equal(promptsWithoutPlan[0], implementStage.buildPrompt(runSpecDirectory, "task"));
  writeFileSync(join(runSpecDirectory, "plan.md"), "# Plan\n");
  for (const promptText of [
    implementStage.buildPrompt(runSpecDirectory, "task", undefined, tddPromptContext),
    implementStage.buildRetryPrompt(runSpecDirectory, "validation.md", tddPromptContext),
  ]) {
    assert.ok(promptText.includes(`${runSpecDirectory}/plan.md`));
    assert.match(promptText, /test\/average\.test\.js/);
    assert.match(promptText, /DECIDED: line in implementation-notes\.md naming the file, why the test was wrong and the fix/);
    assert.match(promptText, /OPEN: line in implementation-notes\.md/);
    assert.match(promptText, /devpipe_tdd_stub/);
  }
});

test("AC7: review checks the work against plan.md and is handed the tdd files implement changed", () => {
  const runSpecDirectory = mkdtempSync(join(tmpdir(), "devpipe-stages-test-"));
  const reviewStage = stageByName("review");
  assert.doesNotMatch(reviewStage.buildPrompt(runSpecDirectory, "task", "0123abcd", { tddFilesChangedSinceUnmark: ["test/a.test.js"] }), /plan\.md/);
  writeFileSync(join(runSpecDirectory, "plan.md"), "# Plan\n");
  const reviewPrompt = reviewStage.buildPrompt(runSpecDirectory, "task", "0123abcd", { tddFilesChangedSinceUnmark: ["test/a.test.js"] });
  assert.ok(reviewPrompt.includes(`${runSpecDirectory}/plan.md`));
  assert.match(reviewPrompt, /changed these tdd-written test files: test\/a\.test\.js\. Each needs a DECIDED: line/);
  assert.match(reviewStage.buildPrompt(runSpecDirectory, "task", "0123abcd", { tddFilesChangedSinceUnmark: [] }), /changed no tdd-written test file/);
});
