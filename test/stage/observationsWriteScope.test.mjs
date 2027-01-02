import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allowed, denied } from "../helpers/guardrailAssertions.mjs";

const guardrailsModulePath = "../../dist/stage/guardrails.js";
const stagesModulePath = "../../dist/stage/stages.js";

function runLayout(writeScope) {
  const workingDirectory = mkdtempSync(join(tmpdir(), "devpipe-observations-scope-"));
  const specDirectory = join(workingDirectory, "specs", "0001-x");
  mkdirSync(join(workingDirectory, ".claude"), { recursive: true });
  mkdirSync(join(workingDirectory, ".git"), { recursive: true });
  mkdirSync(specDirectory, { recursive: true });
  writeFileSync(join(workingDirectory, ".claude", "settings.json"), "{}\n");
  return { stageName: "stage", workingDirectory, specDirectory, writeScope };
}

// The layout a stage really runs under: its write scope read from its definition, so a
// definition given a wider scope fails the denials below.
async function runLayoutOfStage(stageName) {
  const { pipelineStages } = await import(stagesModulePath);
  return { ...runLayout(pipelineStages.find((stageDefinition) => stageDefinition.stageName === stageName).writeScope), stageName };
}

test("every agent stage's write scope permits observations.md in its spec folder", async () => {
  const { fileWriteDenialReason } = await import(guardrailsModulePath);
  const { pipelineStages } = await import(stagesModulePath);
  for (const stageDefinition of pipelineStages) {
    const context = { ...runLayout(stageDefinition.writeScope), stageName: stageDefinition.stageName };
    allowed(fileWriteDenialReason("specs/0001-x/observations.md", context), `${stageDefinition.stageName} relative`);
    allowed(fileWriteDenialReason(join(context.specDirectory, "observations.md"), context), `${stageDefinition.stageName} absolute`);
  }
});

test("tdd may write observations.md only at the spec folder's top, and its denial names both permitted files", async () => {
  const { fileWriteDenialReason } = await import(guardrailsModulePath);
  const context = await runLayoutOfStage("tdd");
  allowed(fileWriteDenialReason("specs/0001-x/observations.md", context), "top of the spec folder");
  allowed(fileWriteDenialReason("specs/0001-x/plan.md", context), "plan.md still");
  denied(fileWriteDenialReason("specs/0001-x/notes/observations.md", context), "nested in the spec folder");
  denied(fileWriteDenialReason("observations.md", context), "worktree root");
  const otherSpecFileReason = fileWriteDenialReason("specs/0001-x/solution.md", context);
  denied(otherSpecFileReason, "another spec document");
  assert.match(otherSpecFileReason, /plan\.md/);
  assert.match(otherSpecFileReason, /observations\.md/);
});

test("implement may write observations.md only at the spec folder's top, and its denial names both permitted files", async () => {
  const { fileWriteDenialReason } = await import(guardrailsModulePath);
  const context = await runLayoutOfStage("implement");
  allowed(fileWriteDenialReason("specs/0001-x/observations.md", context), "top of the spec folder");
  allowed(fileWriteDenialReason("specs/0001-x/implementation-notes.md", context), "implementation-notes.md still");
  denied(fileWriteDenialReason("specs/0001-x/notes/observations.md", context), "nested in the spec folder");
  const otherSpecFileReason = fileWriteDenialReason("specs/0001-x/review.md", context);
  denied(otherSpecFileReason, "another spec document");
  assert.match(otherSpecFileReason, /implementation-notes\.md/);
  assert.match(otherSpecFileReason, /observations\.md/);
});
