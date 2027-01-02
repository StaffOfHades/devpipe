import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reviewMapFileNames } from "../../dist/specification/specFileNames.js";
import { specDocumentLineCap } from "../../dist/specification/specFormat.js";
import { promptSpecDirectory as specDirectory, specWritingPrompts, stageByName } from "../helpers/stagePrompts.mjs";

test("every spec-writing prompt names the spec-authoring skill and the line cap", () => {
  for (const [promptName, promptText] of specWritingPrompts) {
    assert.match(promptText, /spec-authoring skill/, `${promptName} does not name the skill`);
    assert.match(promptText, new RegExp(`under ${specDocumentLineCap} lines`, "i"), `${promptName} does not state the cap`);
  }
});

test("solution prompts keep requirements.md under its cap after an amendment", () => {
  for (const promptName of ["solution buildPrompt", "solution buildInteractivePrompt"]) {
    const promptText = specWritingPrompts.find(([name]) => name === promptName)[1];
    assert.ok(promptText.includes(`amend requirements.md, it stays under its ${specDocumentLineCap}-line cap`), promptName);
  }
});

test("the review asks for every map file, each under the cap, beside review.md", async () => {
  const { reviewMapInstruction } = await import("../../dist/stage/stages.js");
  const reviewPrompt = stageByName("review").buildPrompt(specDirectory, "task", "0123abcd");
  assert.ok(reviewPrompt.includes(reviewMapInstruction(specDirectory)));
  for (const fileName of reviewMapFileNames) {
    assert.ok(reviewPrompt.includes(`${specDirectory}/${fileName}`), fileName);
  }
  assert.match(reviewMapInstruction(specDirectory), /even when it has no entries/);
  assert.ok(reviewMapInstruction(specDirectory).includes(`under ${specDocumentLineCap} lines`));
});

test("the merge-request stage is pointed at tiers 1 and 2 and its summary's section for them", () => {
  const mergeRequestPrompt = stageByName("merge-request").buildPrompt(specDirectory, "task");
  assert.match(mergeRequestPrompt, /review-tier-1\.md and review-tier-2\.md if they exist/);
  assert.match(stageByName("merge-request").systemPrompt, /"Where to look"/);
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
    assert.match(promptText, /devpipe_tdd_stub/);
  }
});

test("AC7: review is pointed at plan.md only when it exists, and names the tdd files implement changed", () => {
  const runSpecDirectory = mkdtempSync(join(tmpdir(), "devpipe-stages-test-"));
  const reviewStage = stageByName("review");
  assert.doesNotMatch(
    reviewStage.buildPrompt(runSpecDirectory, "task", "0123abcd", { tddFilesChangedSinceUnmark: ["test/a.test.js"] }),
    /plan\.md/,
  );
  writeFileSync(join(runSpecDirectory, "plan.md"), "# Plan\n");
  const reviewPrompt = reviewStage.buildPrompt(runSpecDirectory, "task", "0123abcd", { tddFilesChangedSinceUnmark: ["test/a.test.js"] });
  assert.ok(reviewPrompt.includes(`${runSpecDirectory}/plan.md`));
  // Each fragment is the opening of one branch's sentence: the list has to land in its own sentence, and an empty list in the other branch.
  assert.match(reviewPrompt, /changed these tdd-written test files: test\/a\.test\.js\./);
  assert.doesNotMatch(reviewPrompt, /changed no tdd-written test file/);
  const promptWithNoChangedFile = reviewStage.buildPrompt(runSpecDirectory, "task", "0123abcd", { tddFilesChangedSinceUnmark: [] });
  assert.match(promptWithNoChangedFile, /changed no tdd-written test file/);
  assert.doesNotMatch(promptWithNoChangedFile, /these tdd-written test files/);
});
