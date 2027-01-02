import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stageOutputHaltReason } from "../../dist/pipeline/gates.js";
import { runValidationCommands, runValidationNode } from "../../dist/pipeline/validation.js";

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
    stageOutputHaltReason(
      { stageName: "implement", outputArtifact: "implementation-notes.md" },
      "error_max_turns",
      [],
      temporaryDirectory(),
    ),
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

test("a .devpipe.json that holds no object is the same error, never a crash on a property read", () => {
  for (const configText of ["null", "[]", '"text"']) {
    assert.throws(() => runValidationNode(repositoryWithConfig(configText)), /not valid JSON holding an object/);
  }
});

test("validationCommands that is not a list of strings is an error, never an empty gate or a non-string handed to the shell", () => {
  for (const validationCommands of ["npm test", [["npm", "test"]], [7], null]) {
    assert.throws(
      () => runValidationNode(repositoryWithConfig(JSON.stringify({ validationCommands }))),
      /validationCommands in .*\.devpipe\.json is .*not a list of command strings\. Fix it in that file\.$/,
    );
  }
});

test("a malformed validationCommands is reported by the copy in force, with no resume node: the base commit's when it parses", async () => {
  const { execFileSync } = await import("node:child_process");
  const { invalidValidationCommands, readValidationConfig } = await import("../../dist/pipeline/validation.js");
  const workingDirectory = repositoryWithConfig(JSON.stringify({ validationCommands: "npm test" }));
  const git = (...gitArguments) => execFileSync("git", gitArguments, { cwd: workingDirectory, stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("-c", "user.name=devpipe-test", "-c", "user.email=devpipe-test@example.com", "commit", "-q", "--allow-empty", "-m", "empty");
  git("add", "-A");
  git("-c", "user.name=devpipe-test", "-c", "user.email=devpipe-test@example.com", "commit", "-q", "-m", "base");
  const baseCommitSha = git("rev-parse", "HEAD");
  // The worktree's copy is fixed; the base commit's is still the one in force.
  writeFileSync(join(workingDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: ["npm test"] }));

  const baseProblem = invalidValidationCommands(workingDirectory, baseCommitSha);
  assert.match(
    baseProblem.invalidReason,
    new RegExp(`at the run's base commit ${baseCommitSha.slice(0, 8)} is "npm test", not a list of command strings`),
  );
  assert.match(baseProblem.fixAdvice, /fix validationCommands there \(commit it/);
  assert.throws(
    () => readValidationConfig(workingDirectory, baseCommitSha),
    (error) => !/resume --from/.test(error.message) && /base commit/.test(error.message),
  );
  assert.equal(invalidValidationCommands(workingDirectory), undefined, "without a base commit the fixed worktree copy is read");
  assert.equal(invalidValidationCommands(repositoryWithConfig("{ not json")), undefined, "unreadable JSON is the run cap reading's halt");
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
  assert.deepEqual(unresolvedOpenQuestions(documentPath), [{ lineNumber: 1, text: "- OPEN: which db?", startsWrappedLine: false }]);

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
      "claude-opus-5-5": {
        inputTokens: 100,
        outputTokens: 40,
        thinkingTokens: 10,
        cacheReadInputTokens: 900,
        cacheCreationInputTokens: 300,
        costUSD: 1,
      },
      "claude-haiku-5-5": { inputTokens: 5, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 50 },
    },
  });
  assert.deepEqual(tokenUsage, {
    inputTokens: 105,
    outputTokens: 42,
    thinkingTokens: 10,
    cacheReadInputTokens: 900,
    cacheCreationInputTokens: 350,
  });
  const stage = {
    stageName: "review",
    modelIdentifier: "claude-opus-5-5",
    interactive: false,
    costUsd: 1,
    durationMs: 5,
    numTurns: 3,
    resultText: "",
  };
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
  assert.equal(
    stageOutputHaltReason(tddStage, "error_max_turns", [], specDirectory),
    "tdd ended early (error_max_turns) and left plan.md unchanged",
  );
});

// specs/0047: the gates are rows of the transition table (src/pipeline/transitionTable.ts); the
// nodeGates literal and its two readers are retired, so placement is read from the rows.
test("each gate decides as before and the table places it: plan halts on an open question, a node with no gate row never halts (AC1, AC4)", async () => {
  const { planExitHaltDecision, solutionGateHaltDecision, implementExitHaltDecision } = await import("../../dist/pipeline/gates.js");
  const { implementationNotesFileName, requirementsFileName, solutionFileName } = await import("../../dist/specification/specFileNames.js");
  const transitionTableModulePath = "../../dist/pipeline/transitionTable.js";
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const specDirectory = temporaryDirectory();

  writeFileSync(join(specDirectory, requirementsFileName), "OPEN: which cap applies?\n");
  const planHalt = planExitHaltDecision(specDirectory);
  assert.equal(planHalt.haltReason, `open questions in ${requirementsFileName}`);
  assert.equal(planHalt.resumeNode, "research");
  writeFileSync(join(specDirectory, requirementsFileName), "OPEN: which cap applies?\nDECIDED: the lower one.\n");
  assert.equal(planExitHaltDecision(specDirectory), undefined);

  writeFileSync(join(specDirectory, solutionFileName), "# Solution\n");
  assert.equal(solutionGateHaltDecision(specDirectory).resumeNode, "solution");
  writeFileSync(join(specDirectory, implementationNotesFileName), "OPEN: the write was refused\n");
  assert.equal(implementExitHaltDecision(specDirectory).resumeNode, "implement");

  const gatedNodes = (phase) =>
    [...new Set(pipelineTransitionTable.filter((row) => row.phase === phase).map((row) => row.fromNode))].sort();
  assert.deepEqual(gatedNodes("entry"), ["implement", "tdd"]);
  // Review's gate before its verdict edge may sit in its exit phase; no other node gains one.
  assert.deepEqual(
    gatedNodes("exit").filter((nodeName) => nodeName !== "review"),
    ["implement", "plan", "solution", "tdd"],
  );
});

test("the transition table is the only caller of a gate, marker guard or tier-skip check (AC7)", async () => {
  const { existsSync, readdirSync, readFileSync } = await import("node:fs");
  const sourceDirectory = new URL("../../src/", import.meta.url);
  const tableFiles = ["pipeline/transitionTable.ts", "pipeline/transitionInterpreter.ts"];
  const guardedNames = [
    "planExitHaltDecision",
    "solutionGateHaltDecision",
    "tddEntryHaltDecision",
    "tddExitHaltDecision",
    "implementEntryHaltDecision",
    "implementExitHaltDecision",
    "unansweredWebQuestions",
    "reviewGateBeforeVerdictEdge",
    "stageSkippedAtTier",
  ];
  // A guarded name may stand where it is defined, imported or re-exported, and in comments;
  // any mention left over in another file is a caller going around the table.
  const withoutDeclarations = (fileText) =>
    fileText
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/^(?:import|export) [^;]*? from "[^"]+";/gm, "")
      .replace(/\bfunction \w+\(/g, "");
  for (const relativePath of readdirSync(sourceDirectory, { recursive: true }).filter((candidate) => candidate.endsWith(".ts"))) {
    if (tableFiles.includes(relativePath)) continue;
    const fileText = withoutDeclarations(readFileSync(new URL(relativePath, sourceDirectory), "utf8"));
    for (const guardedName of guardedNames)
      assert.doesNotMatch(fileText, new RegExp(`\\b${guardedName}\\b`), `${guardedName} in ${relativePath}`);
  }
  const tableText = tableFiles
    .filter((relativePath) => existsSync(new URL(relativePath, sourceDirectory)))
    .map((relativePath) => withoutDeclarations(readFileSync(new URL(relativePath, sourceDirectory), "utf8")))
    .join("\n");
  for (const guardedName of guardedNames) assert.match(tableText, new RegExp(`\\b${guardedName}\\b`), `the table names ${guardedName}`);
});

test("a passing command's warning lines, on either stream, make validate's warning outcome without failing it", () => {
  const outcome = runValidationCommands(temporaryDirectory(), {
    validationCommands: [
      "echo 'all files | 83.00'; echo 'coverage warning: branch coverage 83.90% is below the warning value 85%' >&2",
      "echo 'lint-tool warning: 2 files skipped'",
    ],
    timeoutSeconds: 30,
  });

  assert.equal(outcome.passed, true, "a warning never fails the gate");
  assert.equal(outcome.failureReport, "");
  assert.deepEqual(outcome.warningLines, [
    "coverage warning: branch coverage 83.90% is below the warning value 85%",
    "lint-tool warning: 2 files skipped",
  ]);
});

test("runtime notices, npm warn lines, linter rows and workflow commands are not validate warnings", () => {
  const outcome = runValidationCommands(temporaryDirectory(), {
    validationCommands: [
      "echo '(node:123) ExperimentalWarning: coverage is experimental'; echo 'npm warn deprecated left-pad'; echo '  3:1  warning  no-console'; echo '::warning::coverage warning: lines'; echo 'ok 4 prints a coverage warning: line'; echo '  coverage warning: indented, as validate prints one it found'",
    ],
    timeoutSeconds: 30,
  });

  assert.equal(outcome.passed, true);
  assert.deepEqual(outcome.warningLines, []);
});

test("a failing command's warning lines stay in its failure report and are not a warning outcome", () => {
  const outcome = runValidationCommands(temporaryDirectory(), {
    validationCommands: ["echo 'coverage warning: line coverage 81.00% is below the warning value 85%' >&2; exit 1"],
    timeoutSeconds: 30,
  });

  assert.equal(outcome.passed, false);
  assert.deepEqual(outcome.warningLines, []);
  assert.match(outcome.failureReport, /FAILED: .*\n[\s\S]*coverage warning: line coverage 81\.00%/);
});

test("a command past its timeout fails and names the timeout", () => {
  const outcome = runValidationCommands(temporaryDirectory(), { validationCommands: ["sleep 5"], timeoutSeconds: 0.2 });

  assert.equal(outcome.passed, false);
  assert.match(outcome.failureReport, /timed out after 0\.2s/);
});
