import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runValidationNode } from "../../dist/pipeline/validation.js";
import { stageOutputHaltReason } from "../../dist/pipeline/gates.js";

const temporaryDirectory = () => mkdtempSync(join(tmpdir(), "devpipe-stage-gates-test-"));
const reviewStage = { stageName: "review", outputArtifact: "review.md" };

test("a stage that wrote no output artifact halts before its gate", () => {
  assert.equal(
    stageOutputHaltReason({ stageName: "plan", outputArtifact: "requirements.md" }, undefined, [], temporaryDirectory()),
    "plan ended without writing requirements.md",
  );
});

test("a stage that ended early and left a stale artifact halts; a rewritten or deliberately kept one does not", () => {
  const specDirectory = temporaryDirectory();
  writeFileSync(join(specDirectory, "review.md"), "VERDICT: APPROVE\n");
  assert.equal(
    stageOutputHaltReason(reviewStage, "error_max_turns", [], specDirectory),
    "review ended early (error_max_turns) and left review.md unchanged",
  );
  assert.equal(stageOutputHaltReason(reviewStage, "error_max_turns", ["review.md"], specDirectory), undefined);
  assert.equal(stageOutputHaltReason(reviewStage, undefined, [], specDirectory), undefined);
});

test("implement is exempt: its notes are optional and validate is its gate", () => {
  assert.equal(
    stageOutputHaltReason({ stageName: "implement", outputArtifact: "implementation-notes.md" }, "error_max_turns", [], temporaryDirectory()),
    undefined,
  );
});

function repositoryWithConfig(configText) {
  const workingDirectory = temporaryDirectory();
  writeFileSync(join(workingDirectory, ".devpipe.json"), configText);
  return workingDirectory;
}

test("validation passes a green command that prints more than execSync's default buffer", () => {
  const chattyCommand = `node -e "process.stdout.write('x'.repeat(3 * 1024 * 1024))"`;
  assert.equal(runValidationNode(repositoryWithConfig(JSON.stringify({ validationCommands: [chattyCommand] }))).passed, true);
});

test("validation fails a command that outlives validationTimeoutSeconds and says so", () => {
  const outcome = runValidationNode(
    repositoryWithConfig(JSON.stringify({ validationCommands: [`node -e "setTimeout(() => {}, 30000)"`], validationTimeoutSeconds: 1 })),
  );
  assert.equal(outcome.passed, false);
  assert.match(outcome.failureReport, /timed out after 1s/);
});

test("an unparseable .devpipe.json is an error, never a skipped gate", () => {
  assert.throws(() => runValidationNode(repositoryWithConfig("{ not json")), /not valid JSON/);
});

test("the task is recorded once in task.md, read back on resume, and the file wins", async () => {
  const { execFileSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { resolveTaskDescription } = await import("../../dist/pipeline/runStart.js");
  const specDirectory = temporaryDirectory();
  execFileSync("git", ["init", "--quiet"], { cwd: specDirectory });
  assert.throws(() => resolveTaskDescription("", specDirectory), /no task recorded/);
  const task = 'Fix `foo` so "$HOME" is quoted';
  assert.equal(resolveTaskDescription(task, specDirectory), task);
  assert.equal(readFileSync(join(specDirectory, "task.md"), "utf8"), `${task}\n`);
  assert.equal(resolveTaskDescription("", specDirectory), task);
  assert.equal(resolveTaskDescription("something else", specDirectory), task);
});

test("validation commands come from the base commit, not from a .devpipe.json rewritten during the run", async () => {
  const { execFileSync } = await import("node:child_process");
  const workingDirectory = temporaryDirectory();
  const gitHere = (...gitArguments) => execFileSync("git", gitArguments, { cwd: workingDirectory, stdio: "pipe" }).toString().trim();
  const commit = (message) => gitHere("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-am", message);
  gitHere("init", "--quiet");
  commit("no config yet");
  const commitWithoutConfig = gitHere("rev-parse", "HEAD");
  writeFileSync(join(workingDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: [`node -e "process.exit(1)"`] }));
  gitHere("add", "-A");
  commit("failing gate");
  const commitWithFailingGate = gitHere("rev-parse", "HEAD");
  writeFileSync(join(workingDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: ["true"] }));
  assert.equal(runValidationNode(workingDirectory, commitWithFailingGate).passed, false);
  assert.equal(runValidationNode(workingDirectory, commitWithoutConfig).passed, true);
  assert.equal(runValidationNode(workingDirectory).passed, true);
});

test("the interactive prompt follows the document: no approval while OPEN: lines are unresolved", async () => {
  const { documentState, humanPromptText, interpretHumanReply, unresolvedOpenQuestions } = await import("../../dist/stage/interactive.js");
  const documentPath = join(temporaryDirectory(), "requirements.md");
  assert.deepEqual(unresolvedOpenQuestions(documentPath), []);
  writeFileSync(documentPath, "- OPEN: which db?\n\nOPEN: which colour?\nDECIDED: blue — owner said so\n");
  assert.deepEqual(unresolvedOpenQuestions(documentPath), [{ lineNumber: 1, text: "- OPEN: which db?", startsWrappedLine: false, carriesSecondMarker: false }]);

  assert.equal(humanPromptText("plan", "requirements.md", "not-written", 0), "[plan] reply ›");
  assert.match(humanPromptText("plan", "requirements.md", "approvable", 0), /type "approve" to accept requirements\.md as it stands/);
  assert.doesNotMatch(humanPromptText("plan", "requirements.md", "open-questions", 2), /approve/);
  assert.match(humanPromptText("plan", "requirements.md", "open-questions", 2), /answer the 2 open questions .* "stop"/);

  assert.equal(documentState(false, 0), "not-written");
  assert.equal(documentState(true, 1), "open-questions");
  assert.equal(documentState(true, 0), "approvable");
  assert.equal(interpretHumanReply(" Approve ", "approvable"), "approve");
  assert.equal(interpretHumanReply("approve", "open-questions"), "approve-refused");
  assert.equal(interpretHumanReply("approve", "not-written"), "approve-refused");
  assert.equal(interpretHumanReply("stop", "not-written"), "stop");
  assert.equal(interpretHumanReply("stop", "approvable"), "send");
  assert.equal(interpretHumanReply("1: postgres", "open-questions"), "send");
  assert.equal(interpretHumanReply("  ", "open-questions"), "empty");
});

test("stage token usage sums the result's per-model usage and lands in the run-log entry", async () => {
  const { runLogStageEntries } = await import("../../dist/run/runLog.js");
  const { stageTokenUsageFromResult } = await import("../../dist/agent/agentSession.js");
  assert.equal(stageTokenUsageFromResult({ type: "result" }), undefined);
  const tokenUsage = stageTokenUsageFromResult({
    modelUsage: {
      "claude-opus-5-5": { inputTokens: 100, outputTokens: 40, thinkingTokens: 10, cacheReadInputTokens: 900, cacheCreationInputTokens: 300, costUSD: 1 },
      "claude-haiku-5-5": { inputTokens: 5, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 50 },
    },
  });
  assert.deepEqual(tokenUsage, { inputTokens: 105, outputTokens: 42, thinkingTokens: 10, cacheReadInputTokens: 900, cacheCreationInputTokens: 350 });
  const stage = { stageName: "review", modelIdentifier: "claude-opus-5-5", interactive: false, costUsd: 1, durationMs: 5, numTurns: 3, resultText: "" };
  assert.deepEqual(runLogStageEntries([{ ...stage, tokenUsage }])[0].tokenUsage, tokenUsage);
  assert.equal(runLogStageEntries([stage])[0].tokenUsage, null);
  assert.equal("resultText" in runLogStageEntries([stage])[0], false);
});

test("AC4: a tdd run that leaves no plan.md, or ends early with it unchanged, halts", async () => {
  const { snapshotSpecDocuments, changedSpecDocuments } = await import("../../dist/specification/specLint.js");
  const tddStage = { stageName: "tdd", outputArtifact: "plan.md" };
  const specDirectory = temporaryDirectory();
  assert.equal(stageOutputHaltReason(tddStage, undefined, [], specDirectory), "tdd ended without writing plan.md");
  const snapshotBefore = snapshotSpecDocuments(specDirectory);
  writeFileSync(join(specDirectory, "plan.md"), "# Plan\n");
  assert.deepEqual(changedSpecDocuments(snapshotBefore, specDirectory), ["plan.md"]);
  assert.equal(stageOutputHaltReason(tddStage, "error_max_turns", ["plan.md"], specDirectory), undefined);
  assert.equal(stageOutputHaltReason(tddStage, "error_max_turns", [], specDirectory), "tdd ended early (error_max_turns) and left plan.md unchanged");
});

test("the gate table answers for every node: plan halts on an open question, a node with no gate never halts", async () => {
  const { nodeEntryHaltDecision, nodeExitHaltDecision } = await import("../../dist/pipeline/gates.js");
  const { implementationNotesFileName, requirementsFileName, solutionFileName } = await import("../../dist/specification/specFileNames.js");
  const specDirectory = temporaryDirectory();
  const workingDirectory = temporaryDirectory();

  writeFileSync(join(specDirectory, requirementsFileName), "OPEN: which cap applies?\n");
  const planHalt = nodeExitHaltDecision("plan", workingDirectory, specDirectory);
  assert.equal(planHalt.haltReason, `open questions in ${requirementsFileName}`);
  assert.equal(planHalt.resumeNode, "research");
  writeFileSync(join(specDirectory, requirementsFileName), "OPEN: which cap applies?\nDECIDED: the lower one.\n");
  assert.equal(nodeExitHaltDecision("plan", workingDirectory, specDirectory), undefined);

  writeFileSync(join(specDirectory, solutionFileName), "# Solution\n");
  assert.equal(nodeExitHaltDecision("solution", workingDirectory, specDirectory).resumeNode, "solution");
  writeFileSync(join(specDirectory, implementationNotesFileName), "OPEN: the write was refused\n");
  assert.equal(nodeExitHaltDecision("implement", workingDirectory, specDirectory).resumeNode, "implement");

  const nodesWithoutGates = ["research", "web-research", "validate", "review", "merge-request"];
  for (const nodeName of nodesWithoutGates) {
    assert.equal(nodeEntryHaltDecision(nodeName, workingDirectory, specDirectory), undefined, nodeName);
    assert.equal(nodeExitHaltDecision(nodeName, workingDirectory, specDirectory), undefined, nodeName);
  }
  for (const nodeName of ["plan", "solution"]) assert.equal(nodeEntryHaltDecision(nodeName, workingDirectory, specDirectory), undefined, nodeName);
});

test("a NEEDS-WEB question left unanswered by a second marker is reported with its line and the hint", async () => {
  const { unansweredWebQuestions, unansweredWebQuestionReportLines } = await import("../../dist/pipeline/gates.js");
  const { researchFileName } = await import("../../dist/specification/specFileNames.js");
  const { secondMarkerHint } = await import("../../dist/specification/specMarkers.js");
  const specDirectory = temporaryDirectory();
  writeFileSync(
    join(specDirectory, researchFileName),
    "# Research\n\nNEEDS-WEB: current vitest major?\nDECIDED: 3 — per web-research.md, closes the NEEDS-WEB: line above\n",
  );
  assert.deepEqual(unansweredWebQuestions("research", specDirectory), ["NEEDS-WEB: current vitest major?"]);
  assert.deepEqual(unansweredWebQuestionReportLines("research", specDirectory), [
    `${researchFileName}:3  NEEDS-WEB: current vitest major?`,
    `  ${secondMarkerHint}`,
  ]);
  assert.deepEqual(unansweredWebQuestionReportLines("solution", specDirectory), []);
  writeFileSync(join(specDirectory, researchFileName), "NEEDS-WEB: current vitest major?\nDECIDED: 3 — per web-research.md\n");
  assert.deepEqual(unansweredWebQuestionReportLines("research", specDirectory), []);
});

test("the gate table is the only caller of a node's halt decision, and both table readers are called", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const sourceDirectory = new URL("../../src/", import.meta.url);
  const sourceText = readdirSync(sourceDirectory, { recursive: true })
    .filter((relativePath) => relativePath.endsWith(".ts"))
    .map((relativePath) => readFileSync(new URL(relativePath, sourceDirectory), "utf8"))
    .join("\n");

  // Whichever file holds them, a gate may be named where it is defined, where it is imported
  // and inside the table; any mention left over is a caller going around the table.
  const gateTableLiteral = /const nodeGates\b[\s\S]*?\n};/g;
  assert.equal(sourceText.match(gateTableLiteral)?.length, 1);
  const sourceOutsideTable = sourceText
    .replace(gateTableLiteral, "")
    .replace(/^(?:import|export) [^;]*? from "[^"]+";/gm, "")
    .replace(/\bfunction \w+\(/g, "");
  for (const gateName of ["planExitHaltDecision", "solutionGateHaltDecision", "tddEntryHaltDecision", "tddExitHaltDecision", "implementEntryHaltDecision", "implementExitHaltDecision"]) {
    assert.equal(sourceOutsideTable.includes(gateName), false, gateName);
  }
  for (const tableReaderName of ["nodeEntryHaltDecision", "nodeExitHaltDecision"]) {
    assert.equal(sourceOutsideTable.includes(`${tableReaderName}(`), true, tableReaderName);
  }
});
