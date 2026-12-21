import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

// specs/0047: one interpreter runs the transition table for full and --stages runs. These read
// the source itself: the shape AC2 and AC12 ask for is the absence of per-node and per-site code.
const sourceDirectory = new URL("../../src/", import.meta.url);
const sourceText = (relativePath) => readFileSync(new URL(relativePath, sourceDirectory), "utf8");
const interpreterModulePath = "../../dist/pipeline/transitionInterpreter.js";
const transitionTableModulePath = "../../dist/pipeline/transitionTable.js";
const nodeNamePattern = "(?:plan|research|web-research|solution|tdd|implement|validate|review|merge-request)";

test("one interpreter: manualStages.ts is gone, and neither the interpreter nor runPipeline.ts branches on a node name (AC2)", { todo: true }, async () => {
  const { runTransitionTable } = await import(interpreterModulePath);
  assert.equal(typeof runTransitionTable, "function");
  assert.equal(existsSync(new URL("pipeline/manualStages.ts", sourceDirectory)), false);
  const everySource = readdirSync(sourceDirectory, { recursive: true })
    .filter((relativePath) => relativePath.endsWith(".ts"))
    .map(sourceText)
    .join("\n");
  assert.equal(everySource.includes("runManualStageSequence"), false);
  const nodeNameBranches = [
    new RegExp(`[!=]==\\s*"${nodeNamePattern}"`),
    new RegExp(`"${nodeNamePattern}"\\s*[!=]==`),
    new RegExp(`\\bcase\\s+"${nodeNamePattern}"\\s*:`),
  ];
  for (const relativePath of ["pipeline/transitionInterpreter.ts", "pipeline/runPipeline.ts"]) {
    const fileText = sourceText(relativePath);
    for (const branchPattern of nodeNameBranches) assert.doesNotMatch(fileText, branchPattern, relativePath);
  }
});

test("the loop-back halt sites go through named halt kinds: per-site reason prefixes are row data, the interpreter prints no halt itself (AC12)", { todo: true }, async () => {
  const { pipelineTransitionTable, transitionHaltKinds } = await import(transitionTableModulePath);
  const haltKindNames = Object.keys(transitionHaltKinds);
  assert.ok(haltKindNames.length >= 2 && haltKindNames.length <= 10, `a small named set: ${haltKindNames.join(", ")}`);
  const rowHaltKinds = (value) =>
    value === null || typeof value !== "object"
      ? []
      : Object.entries(value).flatMap(([key, fieldValue]) => (key === "haltKind" ? [fieldValue] : rowHaltKinds(fieldValue)));
  for (const loopBackRow of pipelineTransitionTable.filter((row) => row.outcome.kind === "loop-back")) {
    assert.ok(rowHaltKinds(loopBackRow).length > 0, `a loop-back row selects its halt kinds: ${JSON.stringify(loopBackRow)}`);
  }

  const tableText = sourceText("pipeline/transitionTable.ts");
  const interpreterText = sourceText("pipeline/transitionInterpreter.ts");
  const runPipelineText = sourceText("pipeline/runPipeline.ts");
  for (const reasonPrefix of ["validation still failing — ", "review still requesting changes — ", "NEEDS-WEB lines remain in "]) {
    assert.ok(tableText.includes(reasonPrefix), `row data holds "${reasonPrefix}"`);
    assert.equal(interpreterText.includes(reasonPrefix), false, `interpreter: "${reasonPrefix}"`);
    assert.equal(runPipelineText.includes(reasonPrefix), false, `runPipeline.ts: "${reasonPrefix}"`);
  }
  assert.doesNotMatch(interpreterText, /\b(?:haltPipeline|haltWithResumeCommand)\(/);
});
