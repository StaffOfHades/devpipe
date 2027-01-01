import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeStageClaude } from "../helpers/fakeStageClaude.mjs";
import { captureConsoleLines } from "../helpers/fakeTrackerCli.mjs";
import { InMemoryForge, InMemoryTracker } from "../helpers/inMemoryContracts.mjs";

// specs/0047 requested changes 1, 3, 4: a run whose shape can only end in a no-op, an
// unfinishable walk, or a gate behind an outward write is refused before it spends anything.
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));
process.env.DEVPIPE_OBSERVATIONS_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-observations-")), "observations.jsonl");
delete process.env.MILVUS_ADDRESS;
const fakeClaude = installFakeStageClaude();

const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
const { pipelineTransitionTable } = await import("../../dist/pipeline/transitionTable.js");

const rating = (complexityTier) => ({
  complexityTier,
  costUsd: 0.001,
  durationMs: 1,
  selfReport: { judgedContextLevel: 1, contextSufficiency: "enough", contextWhy: "the task sentence suffices" },
});

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout() {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-run-shape-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

async function runDevpipe(options) {
  fakeClaude.configure({ stages: {} });
  const checkoutDirectory = committedCheckout();
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-run-shape-log-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  const { runPipeline } = await import("../../dist/pipeline/runPipeline.js");
  const routerCalls = [];
  let settledError;
  await captureConsoleLines(async () => {
    try {
      await runPipeline("Add a clamp function.", checkoutDirectory, {
        worktreeEnabled: false,
        interactiveEnabled: false,
        classifyTask: async () => {
          routerCalls.push("task");
          return rating("standard");
        },
        classifyRequirements: async () => {
          routerCalls.push("requirements");
          return rating("standard");
        },
        ...options,
      });
    } catch (error) {
      settledError = error;
    }
  });
  return {
    settledError,
    routerCalls,
    stageNames: fakeClaude.stageCalls().map((call) => call.stageName),
    specsCreated: existsSync(join(checkoutDirectory, "specs")),
    runLogText: existsSync(runLogPath) ? readFileSync(runLogPath, "utf8") : "",
  };
}

function devpipeCommandLine(commandLineArguments) {
  const workingDirectory = mkdtempSync(join(tmpdir(), "devpipe-run-shape-cli-"));
  return spawnSync(process.execPath, [devpipeEntryPath, ...commandLineArguments], {
    cwd: workingDirectory,
    encoding: "utf8",
    env: { ...process.env, DEVPIPE_RUN_LOG: join(workingDirectory, "runs.jsonl") },
  });
}

for (const listedStages of [["tickets"], ["plan", "tickets"]]) {
  test(`--stages ${listedStages.join(",")} is refused before the run starts: no worktree, no router call, no stage`, async () => {
    const run = await runDevpipe({ onlyStages: listedStages });
    assert.match(run.settledError?.message ?? "", /--stages names "tickets", not a pipeline stage/);
    assert.match(run.settledError.message, /devpipe tickets <doc>/);
    assert.deepEqual(run.routerCalls, []);
    assert.deepEqual(run.stageNames, []);
    assert.equal(run.specsCreated, false, "no spec folder, so no worktree either");
    assert.equal(run.runLogText, "", "a refused run never started, so it logs nothing");
  });
}

// validate is a node but no agent session: the --stages walk never reaches it by name, so listing
// it ran nothing (alone) or silently dropped it (beside review).
for (const listedStages of [["validate"], ["validate", "review"]]) {
  test(`--stages ${listedStages.join(",")} is refused before the run starts, and the stages to list leave validate out`, async () => {
    const run = await runDevpipe({ onlyStages: listedStages });
    assert.match(run.settledError?.message ?? "", /--stages names "validate", not a pipeline stage/);
    assert.match(run.settledError.message, /--stages implement/);
    assert.match(run.settledError.message, /--from validate/);
    assert.match(run.settledError.message, /list only plan, research, web-research, solution, tdd, implement, review, merge-request;/);
    assert.deepEqual(run.routerCalls, []);
    assert.deepEqual(run.stageNames, []);
    assert.equal(run.specsCreated, false, "no spec folder, so no worktree either");
    assert.equal(run.runLogText, "", "a refused run never started, so it logs nothing");
  });
}

test("the CLI refuses --stages tickets with the pointer to devpipe tickets, before touching the repository", () => {
  const refused = devpipeCommandLine(["Add a clamp function.", "--stages", "plan,tickets", "--no-worktree"]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /--stages names "tickets", not a pipeline stage/);
  assert.match(refused.stderr, /devpipe tickets <doc>/);
});

test("--from web-research is refused at the CLI, naming both ways to reach the stage", async () => {
  const refused = devpipeCommandLine(["--spec", "0001-add-clamp", "--from", "web-research"]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /--from web-research is not a resume point/);
  assert.match(refused.stderr, /NEEDS-WEB:/);
  assert.match(refused.stderr, /--stages web-research/);
  const run = await runDevpipe({ startNode: "web-research", resumeSpecDirectoryName: "0001-add-clamp" });
  assert.match(run.settledError?.message ?? "", /--from web-research is not a resume point/);
  assert.deepEqual(run.routerCalls, []);
  assert.deepEqual(run.stageNames, []);
});

const mergeRequestGateTables = {
  "an exit row": [
    ...pipelineTransitionTable,
    {
      fromNode: "merge-request",
      phase: "exit",
      guard: "plan-open-questions",
      runModes: ["full", "stages"],
      outcome: { kind: "halt", haltKind: "gate", resumeFlags: "attempt" },
    },
  ],
  "a marker row": [
    ...pipelineTransitionTable,
    ...pipelineTransitionTable
      .filter((row) => row.fromNode === "plan" && row.phase === "marker")
      .map((row) => ({ ...row, fromNode: "merge-request" })),
  ],
  // Edge rows run behind the publish too: review's own halt and loop-back rows, moved here.
  "a halting edge row": [
    ...pipelineTransitionTable,
    ...pipelineTransitionTable
      .filter((row) => row.fromNode === "review" && row.phase === "edge" && row.outcome.kind === "halt")
      .map((row) => ({ ...row, fromNode: "merge-request" })),
  ],
  "a loop-back edge row": [
    ...pipelineTransitionTable,
    ...pipelineTransitionTable
      .filter((row) => row.fromNode === "review" && row.phase === "edge" && row.outcome.kind === "loop-back")
      .map((row) => ({ ...row, fromNode: "merge-request" })),
  ],
};

test("every table that moves a row onto merge-request adds at least one row", () => {
  for (const [rowDescription, transitionTable] of Object.entries(mergeRequestGateTables)) {
    assert.ok(
      transitionTable.length > pipelineTransitionTable.length,
      `${rowDescription}: no row was added, so the refusal would go untested`,
    );
  }
});

for (const [rowDescription, transitionTable] of Object.entries(mergeRequestGateTables)) {
  test(`${rowDescription} on merge-request fails table resolution before any node runs: no push, merge request or ticket note`, async () => {
    const forge = new InMemoryForge();
    const tracker = new InMemoryTracker();
    const run = await runDevpipe({ transitionTable, collaborators: { forge, tracker }, issueReference: "7", publishTicketOverride: true });
    assert.match(run.settledError?.message ?? "", /row on merge-request would run after its outward write/);
    assert.deepEqual(run.stageNames, []);
    assert.deepEqual(forge.calls, []);
    assert.deepEqual(tracker.calls, []);
  });
}

// A row slot holds the halt kind it is named for, and a row's own outcome halts only with a
// kind a guard can supply: the row types say so, and a table handed over untyped is refused.
const misplacedHaltKindTables = {
  "a cap slot holding a gate halt": {
    transitionTable: pipelineTransitionTable.map((row) => (row.capHalt ? { ...row, capHalt: { haltKind: "gate" } } : row)),
    refusal: /capHalt is a loop-back-cap halt, not gate/,
  },
  "a routing slot holding an unreadable-record halt": {
    transitionTable: pipelineTransitionTable.map((row) =>
      row.routingHalt ? { ...row, routingHalt: { haltKind: "unreadable-record" } } : row,
    ),
    refusal: /routingHalt is a requirements-routing halt, not unreadable-record/,
  },
  "a row outcome halting with a slot's kind": {
    transitionTable: [
      ...pipelineTransitionTable,
      {
        fromNode: "plan",
        phase: "exit",
        guard: "plan-open-questions",
        runModes: ["full"],
        outcome: { kind: "halt", haltKind: "loop-back-cap" },
      },
    ],
    refusal: /a row's own outcome halts with one of gate, retry-implement: loop-back-cap/,
  },
};

// A row's outcome reads parts of its guard's match; a guard that never hands that part is
// refused at resolution, where it used to print a gate halt with no decision or write an
// empty trigger and failure report.
const regardedRow = (row, guard) => ({ ...row, guard });
const mispairedGuardTables = {
  "a gate halt on a guard that hands no decision": {
    transitionTable: pipelineTransitionTable.map((row) =>
      row.outcome.haltKind === "gate" && row.fromNode === "plan" ? regardedRow(row, "always") : row,
    ),
    refusal: /guard always hands a plain match, and this row's outcome reads gate or printed-halt/,
  },
  "a validation loop-back on a guard without a failure report": {
    transitionTable: pipelineTransitionTable.map((row) =>
      row.outcome.edgeName === "validate→implement" ? regardedRow(row, "review-requested-changes") : row,
    ),
    refusal: /guard review-requested-changes hands a trigger match, and this row's outcome reads validation-failure/,
  },
  "a web-research round on a guard without questions": {
    transitionTable: pipelineTransitionTable.map((row) =>
      row.traversal === "after-emitter-folds-in" ? regardedRow(row, "validation-failed") : row,
    ),
    refusal: /guard validation-failed hands a validation-failure match, and this row's outcome reads web-questions/,
  },
  "a routing row on a guard without a routing state": {
    transitionTable: pipelineTransitionTable.map((row) => (row.phase === "routing" ? regardedRow(row, "always") : row)),
    refusal: /guard always hands a plain match, and this row's outcome reads routing/,
  },
};

for (const [tableDescription, { transitionTable, refusal }] of Object.entries({ ...misplacedHaltKindTables, ...mispairedGuardTables })) {
  test(`${tableDescription} fails table resolution before any node runs`, async () => {
    const run = await runDevpipe({ transitionTable });
    assert.match(run.settledError?.message ?? "", refusal);
    assert.deepEqual(run.stageNames, []);
  });
}
