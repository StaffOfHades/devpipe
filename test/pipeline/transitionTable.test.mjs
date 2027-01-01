import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installFakeStageClaude } from "../helpers/fakeStageClaude.mjs";
import { captureConsoleLines } from "../helpers/fakeTrackerCli.mjs";

// specs/0047: every transition is a row of one plain-data table in src/pipeline/transitionTable.ts,
// and one interpreter runs it for full and --stages runs. runPipeline takes the table as an
// option (tests and, later, named workflows), so a test-only table is derived from the real one
// and run through the real interpreter with a fake Claude CLI at zero tokens.
// Row vocabulary these tests pin: { fromNode, phase, guard, runModes, outcome } with phase one of
// routing | skip | entry | marker | exit | edge, runModes a subset of full | stages, guard a key of
// transitionGuards, outcome.kind one of advance (toNode) | loop-back (edgeName) | halt | end, and
// every haltKind field anywhere in a row a key of transitionHaltKinds.
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));
process.env.DEVPIPE_OBSERVATIONS_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-observations-")), "observations.jsonl");
delete process.env.MILVUS_ADDRESS;
const fakeClaude = installFakeStageClaude();

const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const transitionTableModulePath = "../../dist/pipeline/transitionTable.js";
const nodesModulePath = "../../dist/pipeline/nodes.js";
const routerModulePath = "../../dist/routing/router.js";

const rowPhases = ["routing", "skip", "entry", "marker", "exit", "edge"];
const runModeNames = ["full", "stages"];
const outcomeKinds = ["advance", "loop-back", "halt", "end"];

const taskText = "Add a clamp function constraining a number to an inclusive range.";
const resolvedRequirements =
  "# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp(value, low, high) bounds value to [low, high].\n\n## Open questions\n\nOPEN: Inclusive bounds?\nDECIDED: inclusive — owner.\n";
const webQuestionLine = "NEEDS-WEB: Does Math.min coerce strings?";
const needsWebRequirements = `# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp bounds value.\n\n## Open questions\n\n${webQuestionLine}\n`;
const researchDocument = "# Research\n\n- src/calculator.js holds every function.\n";
const webResearchAnswer = { write: { "web-research.md": "# Web research\n\n- Math.min coerces strings to numbers.\n" } };
const planWrites = { write: { "requirements.md": resolvedRequirements } };
const throughResearch = { plan: planWrites, research: { write: { "research.md": researchDocument } } };
const passingValidation = { ".devpipe.json": JSON.stringify({ validationCommands: [`node -e "process.exit(0)"`] }) };

const rating = (complexityTier) => ({
  complexityTier,
  costUsd: 0.001,
  durationMs: 1,
  selfReport: { judgedContextLevel: 1, contextSufficiency: "enough", contextWhy: "the task sentence suffices" },
});

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout(files = {}) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-transition-table-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  for (const [relativePath, content] of Object.entries(files)) writeFileSync(join(checkoutDirectory, relativePath), content);
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

function withoutAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

async function runDevpipe({
  checkoutDirectory = committedCheckout(),
  firstTier = "trivial",
  secondTier = firstTier,
  stages = throughResearch,
  options = {},
}) {
  fakeClaude.configure({ stages });
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-transition-table-log-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  const { runPipeline } = await import(pipelineModulePath);
  let requirementsRatingCalls = 0;
  let settled;
  const { capturedLines } = await captureConsoleLines(async () => {
    try {
      settled = {
        result: await runPipeline(taskText, checkoutDirectory, {
          worktreeEnabled: false,
          interactiveEnabled: false,
          classifyTask: async () => rating(firstTier),
          classifyRequirements: async () => {
            requirementsRatingCalls += 1;
            return rating(secondTier);
          },
          ...options,
        }),
      };
    } catch (error) {
      settled = { error };
    }
  });
  const specsDirectory = join(checkoutDirectory, "specs");
  const specDirectoryName = existsSync(specsDirectory) ? readdirSync(specsDirectory).find((entry) => /^\d{4}-/.test(entry)) : undefined;
  const runLogLines = existsSync(runLogPath)
    ? readFileSync(runLogPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  return {
    settled,
    requirementsRatingCalls,
    consoleLines: capturedLines.flatMap((line) => line.split("\n")).map(withoutAnsi),
    stageCalls: fakeClaude.stageCalls(),
    specDirectoryName,
    specDirectory: specDirectoryName ? join(specsDirectory, specDirectoryName) : undefined,
    outcome: runLogLines.at(-1)?.outcome ?? `no run-log line; ${settled.error?.message ?? "settled"}`,
  };
}

const stageNames = (run) => run.stageCalls.map((call) => call.stageName);
const describeRun = (run) => `${run.outcome}\n${run.consoleLines.join("\n")}`;
const resumeLines = (run) => run.consoleLines.filter((line) => line.includes("devpipe") && line.includes("--spec "));
const edgesRecord = (run) =>
  existsSync(join(run.specDirectory, "edges.md")) ? readFileSync(join(run.specDirectory, "edges.md"), "utf8") : "";
const bannerLine = (run, stageName) =>
  run.consoleLines.find((line) => line.startsWith("━━") && new RegExp(`(\\s|^━━ )${stageName}(?=\\s)`).test(line));

const rowsFor = (table, runMode) => table.filter((row) => row.runModes.includes(runMode));
const rowsFrom = (rows, fromNode, phase) => rows.filter((row) => row.fromNode === fromNode && row.phase === phase);
const hasAdvance = (rows, fromNode, toNode) =>
  rowsFrom(rows, fromNode, "edge").some((row) => row.outcome.kind === "advance" && row.outcome.toNode === toNode);

function haltKindFieldsOf(value) {
  if (Array.isArray(value)) return value.flatMap(haltKindFieldsOf);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, fieldValue]) => (key === "haltKind" ? [fieldValue] : haltKindFieldsOf(fieldValue)));
}

function functionPathsIn(value, path = "row") {
  if (typeof value === "function") return [path];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, fieldValue]) => functionPathsIn(fieldValue, `${path}.${key}`));
}

test("the table is plain data: an array of plain row records, no function anywhere, every guard and halt kind named by its registry (AC10, AC8)", async () => {
  const { pipelineTransitionTable, transitionGuards, transitionHaltKinds } = await import(transitionTableModulePath);
  assert.ok(Array.isArray(pipelineTransitionTable) && pipelineTransitionTable.length > 0);
  assert.deepEqual(JSON.parse(JSON.stringify(pipelineTransitionTable)), pipelineTransitionTable, "rows survive a JSON round trip");
  for (const [rowIndex, row] of pipelineTransitionTable.entries()) {
    const rowLabel = `row ${rowIndex}: ${JSON.stringify(row)}`;
    assert.equal(Object.getPrototypeOf(row), Object.prototype, rowLabel);
    assert.deepEqual(functionPathsIn(row), [], rowLabel);
    assert.equal(typeof row.fromNode, "string", rowLabel);
    assert.ok(rowPhases.includes(row.phase), rowLabel);
    assert.ok(row.runModes.length > 0 && row.runModes.every((runMode) => runModeNames.includes(runMode)), rowLabel);
    assert.equal(typeof transitionGuards[row.guard], "function", rowLabel);
    assert.ok(outcomeKinds.includes(row.outcome.kind), rowLabel);
    for (const haltKind of haltKindFieldsOf(row))
      assert.equal(typeof transitionHaltKinds[haltKind], "function", `${rowLabel} names ${haltKind}`);
  }
});

test("every transition a full run takes is a row: forward edges, tier skips, loop-backs, NEEDS-WEB, the validate stall and the end after merge-request (AC1)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const { loopBackEdges } = await import(nodesModulePath);
  const fullRows = rowsFor(pipelineTransitionTable, "full");
  const forwardEdges = [
    ["plan", "research"],
    ["research", "solution"],
    ["solution", "tdd"],
    ["tdd", "implement"],
    ["implement", "validate"],
    ["validate", "review"],
    ["review", "merge-request"],
  ];
  for (const [fromNode, toNode] of forwardEdges) assert.ok(hasAdvance(fullRows, fromNode, toNode), `${fromNode} → ${toNode}`);
  assert.ok(
    rowsFrom(fullRows, "merge-request", "edge").some((row) => row.outcome.kind === "end"),
    "the run ends after merge-request",
  );
  for (const loopBackEdge of loopBackEdges) {
    const edgeRows = fullRows.filter((row) => row.outcome.kind === "loop-back" && row.outcome.edgeName === loopBackEdge.edgeName);
    assert.ok(edgeRows.length > 0 && edgeRows.every((row) => row.fromNode === loopBackEdge.fromNode), loopBackEdge.edgeName);
    assert.ok(
      edgeRows.every((row) => row.phase === (loopBackEdge.toNode === "web-research" ? "marker" : "edge")),
      loopBackEdge.edgeName,
    );
  }
  assert.deepEqual([...new Set(fullRows.filter((row) => row.phase === "skip").map((row) => row.fromNode))].sort(), ["solution", "tdd"]);
  assert.ok(
    rowsFrom(fullRows, "validate", "edge").some((row) => row.outcome.kind === "halt"),
    "the validate stall halt",
  );
  assert.ok(
    fullRows.some((row) => row.phase === "routing"),
    "the second routing pass",
  );
});

test("nodeAfter is a view of the table: the full run's advance rows from plan to implement (AC1, AC5)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const { nodeAfter } = await import(nodesModulePath);
  const fullRows = rowsFor(pipelineTransitionTable, "full");
  const advanceView = Object.fromEntries(
    ["plan", "research", "solution", "tdd", "implement"].flatMap((fromNode) =>
      rowsFrom(fullRows, fromNode, "edge")
        .filter((row) => row.outcome.kind === "advance")
        .map((row) => [fromNode, row.outcome.toNode]),
    ),
  );
  assert.deepEqual({ ...nodeAfter }, advanceView);
});

test("--stages rows: validate failure and REQUEST_CHANGES halt where a full run loops back, gates and skips serve both modes, routing follows plan (AC3, AC11)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const stagesRows = rowsFor(pipelineTransitionTable, "stages");
  for (const [fromNode, edgeName] of [
    ["validate", "validate→implement"],
    ["review", "review→implement"],
  ]) {
    assert.equal(
      stagesRows.some((row) => row.outcome.kind === "loop-back" && row.outcome.edgeName === edgeName),
      false,
      `${edgeName} is full-run only`,
    );
    assert.ok(
      rowsFrom(stagesRows, fromNode, "edge").some((row) => row.outcome.kind === "halt"),
      `${fromNode} halts on --stages`,
    );
  }
  for (const edgeName of ["plan→web-research", "research→web-research"]) {
    assert.ok(
      stagesRows.some((row) => row.outcome.kind === "loop-back" && row.outcome.edgeName === edgeName),
      edgeName,
    );
  }
  for (const row of pipelineTransitionTable.filter((candidate) => ["skip", "entry", "exit"].includes(candidate.phase))) {
    assert.deepEqual([...row.runModes].sort(), ["full", "stages"], `a hand-picked list picks stages, never gates: ${JSON.stringify(row)}`);
  }
  assert.ok(hasAdvance(stagesRows, "implement", "validate"), "validate follows a listed implement");
  assert.ok(rowsFrom(stagesRows, "plan", "routing").length > 0, "a --stages run rates after plan");
  assert.ok(rowsFrom(stagesRows, "merge-request", "edge").some((row) => row.outcome.kind === "end"));
});

test("a --stages REQUEST_CHANGES review halts 'review requested changes', resumes implement with --retry-context review.md and records nothing (AC3, AC4)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  assert.ok(rowsFrom(rowsFor(pipelineTransitionTable, "stages"), "review", "edge").some((row) => row.outcome.kind === "halt"));
  const run = await runDevpipe({
    stages: {
      review: {
        write: { "review.md": "# Review\n\nOne finding.\n\nVERDICT: REQUEST_CHANGES\n", "review-tier-1.md": "# Tier 1 — Must review\n" },
      },
    },
    options: { onlyStages: ["review"] },
  });
  assert.equal(run.outcome, "halt: review requested changes", describeRun(run));
  assert.deepEqual(stageNames(run), ["review"]);
  assert.deepEqual(resumeLines(run), [`  devpipe --retry-context review.md --spec ${run.specDirectoryName} --from implement`]);
  assert.equal(edgesRecord(run), "", "a --stages REQUEST_CHANGES records no traversal");
});

// #86: the CLI hands a retry context only to a resume --from implement; the eval harness hands
// one to a --stages implement, which runs the retry prompt and stops behind validate.
test("a --stages implement given a retry context runs on its retry prompt, then validate; without one it runs the plain prompt", async () => {
  const retried = await runDevpipe({
    checkoutDirectory: committedCheckout(passingValidation),
    stages: {},
    options: { onlyStages: ["implement"], retryContextFileName: "validation.md" },
  });
  assert.equal(retried.outcome, "completed (manual stages)", describeRun(retried));
  assert.deepEqual(stageNames(retried), ["implement"]);
  assert.match(retried.stageCalls[0].userPrompt, /validation\.md records exactly\s+what failed/);
  assert.match(retried.stageCalls[0].userPrompt, /a new DECIDED: line superseding the old one/);
  assert.ok(
    retried.consoleLines.some((line) => line.includes("validate pass")),
    describeRun(retried),
  );

  const plain = await runDevpipe({
    checkoutDirectory: committedCheckout(passingValidation),
    stages: {},
    options: { onlyStages: ["implement"] },
  });
  assert.equal(plain.outcome, "completed (manual stages)", describeRun(plain));
  assert.doesNotMatch(plain.stageCalls[0].userPrompt, /previous implementation attempt/);
});

// The CLI accepts --stages <list> --from implement --retry-context <file>: --from is all it checks.
test("a --stages list that starts with another stage ignores a retry context: no stage takes its retry prompt", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(passingValidation),
    options: { onlyStages: ["plan", "research", "implement"], retryContextFileName: "review.md" },
  });
  assert.equal(run.outcome, "completed (manual stages)", describeRun(run));
  assert.deepEqual(stageNames(run), ["plan", "research", "implement"]);
  assert.match(run.stageCalls[0].userPrompt, /^Task: /);
  for (const stageCall of run.stageCalls) assert.doesNotMatch(stageCall.userPrompt, /review\.md/, stageCall.stageName);
});

// Review on PR #91: a run that honors a retry context must print resume commands that carry it
// and that the CLI accepts; one rule decides all three.
test("the CLI takes --retry-context with --from implement or a list that starts on implement, and only with --spec", async () => {
  const { retryContextRefusal, listedRunHonorsRetryContext } = await import(transitionTableModulePath);
  assert.equal(retryContextRefusal(undefined, "implement", true), undefined);
  assert.equal(retryContextRefusal(["implement"], undefined, true), undefined);
  assert.equal(retryContextRefusal(["review", "implement"], undefined, true), undefined, "a list runs in pipeline order: implement first");
  assert.equal(retryContextRefusal(["implement"], "implement", true), undefined);
  const notHonored = /--retry-context only applies when resuming with --from implement, or with a --stages list that starts on implement/;
  assert.match(retryContextRefusal(undefined, undefined, true), notHonored);
  assert.match(retryContextRefusal(undefined, "review", true), notHonored);
  assert.match(
    retryContextRefusal(["plan", "implement"], "implement", true),
    notHonored,
    "--from does not rescue a list that starts elsewhere",
  );
  assert.match(retryContextRefusal(["review"], undefined, true), notHonored);
  assert.match(retryContextRefusal(["implement"], undefined, false), /requires --spec/);
  assert.equal(listedRunHonorsRetryContext(["implement", "review"]), true);
  assert.equal(listedRunHonorsRetryContext(["research", "implement"]), false);
  assert.equal(listedRunHonorsRetryContext([]), false);
});

test("a --stages implement on a retry context prints resume commands that carry it: a start-of-run halt and a usage limit", async () => {
  const { retryContextRefusal } = await import(transitionTableModulePath);
  const { UsageLimitReachedError } = await import("../../dist/agent/claudeCli.js");
  const invalidRunCap = { ".devpipe.json": JSON.stringify({ maximumLoopBacksPerRun: 0 }) };
  const retryOptions = { onlyStages: ["implement"], retryContextFileName: "validation.md" };

  const capHalt = await runDevpipe({ checkoutDirectory: committedCheckout(invalidRunCap), stages: {}, options: retryOptions });
  assert.match(capHalt.outcome, /^halt: maximumLoopBacksPerRun/, describeRun(capHalt));
  assert.deepEqual(resumeLines(capHalt), [
    `  devpipe --retry-context validation.md --spec ${capHalt.specDirectoryName} --stages implement`,
  ]);
  assert.equal(retryContextRefusal(["implement"], undefined, true), undefined, "the printed command is one the CLI takes");

  const limitHalt = await runDevpipe({
    checkoutDirectory: committedCheckout(passingValidation),
    stages: {},
    options: {
      ...retryOptions,
      classifyTask: async () => {
        throw new UsageLimitReachedError("route", "router-model", undefined, 0);
      },
    },
  });
  assert.equal(limitHalt.outcome, "halt: usage limit reached during route", describeRun(limitHalt));
  assert.deepEqual(resumeLines(limitHalt), [
    `  devpipe --retry-context validation.md --spec ${limitHalt.specDirectoryName} --stages implement`,
  ]);

  // A list that ignores the retry context never prints it: the CLI would refuse that command.
  const ignoredHalt = await runDevpipe({
    checkoutDirectory: committedCheckout(invalidRunCap),
    stages: {},
    options: { onlyStages: ["research", "implement"], retryContextFileName: "validation.md" },
  });
  assert.deepEqual(resumeLines(ignoredHalt), [`  devpipe --spec ${ignoredHalt.specDirectoryName} --stages research,implement`]);
});

test("a --stages trivial run skips solution with the status-quo stub and tdd, with today's banners (AC3, AC4)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  for (const skippedNode of ["solution", "tdd"])
    assert.ok(rowsFrom(rowsFor(pipelineTransitionTable, "stages"), skippedNode, "skip").length > 0, skippedNode);
  const run = await runDevpipe({ stages: {}, options: { onlyStages: ["solution", "tdd"] } });
  assert.equal(run.outcome, "completed (manual stages)", describeRun(run));
  assert.deepEqual(stageNames(run), []);
  assert.equal(
    readFileSync(join(run.specDirectory, "solution.md"), "utf8"),
    "# Solution\n\nDECIDED: solution status-quo — trivial tier auto-select\n",
  );
  assert.ok(run.consoleLines.includes("━━ solution skipped: trivial tier — status-quo auto-selected"), describeRun(run));
  assert.ok(run.consoleLines.includes("━━ tdd skipped: trivial tier"), describeRun(run));
});

test("a --stages merge-request publishes and neither posts nor offers a ticket note, even with --issue (AC3, AC4)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  assert.ok(rowsFrom(rowsFor(pipelineTransitionTable, "stages"), "merge-request", "edge").some((row) => row.outcome.kind === "end"));
  const run = await runDevpipe({
    stages: { "merge-request": { write: { "merge-request.md": "# Add clamp\n\nAdds clamp.\n" } } },
    options: { onlyStages: ["merge-request"], issueReference: "#30" },
  });
  assert.equal(run.outcome, "completed (manual stages)", describeRun(run));
  assert.ok(run.consoleLines.includes("publish: push skipped — no origin remote"), describeRun(run));
  assert.equal(
    run.consoleLines.some((line) => line.startsWith("ticket:")),
    false,
    describeRun(run),
  );
});

test("a --stages NEEDS-WEB round records the implement model routed at the run's tier, not the emitter's model (AC3, AC5)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const { sonnetModelIdentifier, opusModelIdentifier } = await import(routerModulePath);
  assert.ok(
    rowsFor(pipelineTransitionTable, "stages").some(
      (row) => row.outcome.kind === "loop-back" && row.outcome.edgeName === "plan→web-research",
    ),
  );
  const run = await runDevpipe({
    firstTier: "standard",
    stages: { plan: [{ write: { "requirements.md": needsWebRequirements } }, planWrites], "web-research": webResearchAnswer },
    options: { onlyStages: ["plan"] },
  });
  assert.equal(run.outcome, "completed (manual stages)", describeRun(run));
  assert.deepEqual(stageNames(run), ["plan", "web-research", "plan"]);
  assert.equal(run.stageCalls[0].model, sonnetModelIdentifier);
  const traverseLines = edgesRecord(run)
    .split("\n")
    .filter((line) => / traverse plan→web-research /.test(line));
  assert.equal(traverseLines.length, 1, edgesRecord(run));
  assert.match(traverseLines[0], new RegExp(` · model ${opusModelIdentifier} · `));
});

test("--stages banners count within the list, the validate banner after a listed implement has no position, a full run counts all eight nodes (AC3, AC4)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  assert.ok(hasAdvance(rowsFor(pipelineTransitionTable, "stages"), "implement", "validate"));

  const listed = await runDevpipe({ options: { onlyStages: ["plan", "research"] } });
  assert.equal(listed.outcome, "completed (manual stages)", describeRun(listed));
  assert.match(bannerLine(listed, "plan") ?? "", /^━━ \[[^\]]*\] 1\/2 plan · /, describeRun(listed));
  assert.match(bannerLine(listed, "research") ?? "", /^━━ \[[^\]]*\] 2\/2 research · /, describeRun(listed));

  const implementOnly = await runDevpipe({
    checkoutDirectory: committedCheckout(passingValidation),
    stages: {},
    options: { onlyStages: ["implement"] },
  });
  assert.equal(implementOnly.outcome, "completed (manual stages)", describeRun(implementOnly));
  assert.match(bannerLine(implementOnly, "implement") ?? "", /^━━ \[[^\]]*\] 1\/1 implement · /, describeRun(implementOnly));
  assert.equal(bannerLine(implementOnly, "validate"), "━━ validate · code gate · code");

  const full = await runDevpipe({ checkoutDirectory: committedCheckout(passingValidation) });
  assert.match(full.outcome, /^halt: review ended without writing review\.md/, describeRun(full));
  for (const [nodeName, position] of [
    ["plan", "1/8"],
    ["research", "2/8"],
    ["implement", "5/8"],
    ["validate", "6/8"],
    ["review", "7/8"],
  ]) {
    assert.match(
      bannerLine(full, nodeName) ?? "",
      new RegExp(`^━━ \\[[^\\]]*\\] ${position} ${nodeName} · `),
      `${nodeName}\n${describeRun(full)}`,
    );
  }
});

test("runPipeline runs a test-only table: a forward edge redirected in the data changes the path with no interpreter edit (AC6, AC10)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const planStraightToReview = pipelineTransitionTable.map((row) =>
    row.fromNode === "plan" && row.phase === "edge" && row.outcome.kind === "advance"
      ? { ...row, outcome: { ...row.outcome, toNode: "review" } }
      : row,
  );
  const run = await runDevpipe({ options: { transitionTable: planStraightToReview } });
  assert.deepEqual(stageNames(run), ["plan", "review"], describeRun(run));
  assert.match(run.outcome, /^halt: review ended without writing review\.md/, describeRun(run));
});

// The one test below the runPipeline seam: it builds a run context by hand, pinning only the
// fields plan.md lists as required, over a table whose nodes need no model session.
test("runTransitionTable runs a test-only table over a hand-built run context: solution skipped, validate passes, the run ends (AC10)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const interpreterModulePath = "../../dist/pipeline/transitionInterpreter.js";
  const { runTransitionTable } = await import(interpreterModulePath);
  const fullRows = rowsFor(pipelineTransitionTable, "full");
  const [unconditionalAdvance] = rowsFrom(fullRows, "plan", "edge").filter((row) => row.outcome.kind === "advance");
  const validatePassRows = rowsFrom(fullRows, "validate", "edge").filter(
    (row) => row.outcome.kind === "advance" && row.outcome.toNode === "review",
  );
  assert.ok(unconditionalAdvance && validatePassRows.length > 0);
  const skipThenValidate = [
    ...rowsFrom(fullRows, "solution", "skip"),
    { ...unconditionalAdvance, fromNode: "solution", outcome: { kind: "advance", toNode: "validate" } },
    ...validatePassRows.map((row) => ({ ...row, outcome: { kind: "end" } })),
  ];

  const executionDirectory = committedCheckout(passingValidation);
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-transition-table-spec-"));
  git(specDirectory, "init", "-q");
  git(specDirectory, "config", "user.name", "devpipe-test");
  git(specDirectory, "config", "user.email", "devpipe-test@example.com");
  fakeClaude.configure({ stages: {} });
  const runContext = {
    specDirectory,
    executionDirectory,
    repositoryPath: executionDirectory,
    taskDescription: taskText,
    startNode: "solution",
    complexityTier: "trivial",
    stageResults: [],
    runStepTracker: { currentStep: "route" },
    maximumLoopBacksPerRun: 5,
  };
  let outcome;
  const { capturedLines } = await captureConsoleLines(async () => {
    outcome = await runTransitionTable(skipThenValidate, "full", runContext);
  });
  const consoleLines = capturedLines.flatMap((line) => line.split("\n")).map(withoutAnsi);
  assert.equal(outcome, "completed", consoleLines.join("\n"));
  assert.ok(consoleLines.includes("━━ solution skipped: trivial tier — status-quo auto-selected"), consoleLines.join("\n"));
  assert.ok(
    consoleLines.some((line) => /^━━ \[[^\]]*\] 6\/8 validate · code gate · code/.test(line)),
    consoleLines.join("\n"),
  );
  assert.equal(
    readFileSync(join(specDirectory, "solution.md"), "utf8"),
    "# Solution\n\nDECIDED: solution status-quo — trivial tier auto-select\n",
  );
  assert.deepEqual(runContext.stageResults, []);
  assert.equal(runContext.runStepTracker.currentStep, "validate");
  assert.deepEqual(fakeClaude.stageCalls(), [], "no model session ran");
});

test("a gate added as a row takes effect with no interpreter edit: solution's gate on research's entry halts before research (AC6)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const solutionExitRows = rowsFrom(pipelineTransitionTable, "solution", "exit");
  assert.ok(solutionExitRows.length > 0);
  const gatedResearch = [...pipelineTransitionTable, ...solutionExitRows.map((row) => ({ ...row, fromNode: "research", phase: "entry" }))];
  const run = await runDevpipe({ options: { transitionTable: gatedResearch } });
  assert.deepEqual(stageNames(run), ["plan"], describeRun(run));
  assert.equal(run.outcome, "halt: solution.md has no DECIDED: solution line", describeRun(run));
  assert.ok(
    resumeLines(run).some((line) => /--from solution$/.test(line)),
    describeRun(run),
  );
});

test("a tier skip added as a row takes effect with no interpreter edit: research skipped on the trivial tier (AC6)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const tddSkipRows = rowsFrom(pipelineTransitionTable, "tdd", "skip");
  assert.ok(tddSkipRows.length > 0);
  const researchSkipped = [...pipelineTransitionTable, ...tddSkipRows.map((row) => ({ ...row, fromNode: "research" }))];
  const run = await runDevpipe({ options: { transitionTable: researchSkipped } });
  assert.ok(run.consoleLines.includes("━━ research skipped: trivial tier"), describeRun(run));
  assert.deepEqual(stageNames(run), ["plan", "implement", "review"], describeRun(run));
});

test("a guard or outcome the interpreter cannot resolve halts or throws, never advancing; so does a node left without an edge row (AC8)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const isPlanAdvance = (row) => row.fromNode === "plan" && row.phase === "edge";
  const brokenTables = {
    "unknown guard": [
      ...pipelineTransitionTable,
      {
        fromNode: "plan",
        phase: "exit",
        guard: "no-such-guard",
        runModes: ["full", "stages"],
        outcome: { kind: "advance", toNode: "research" },
      },
    ],
    "unknown outcome": pipelineTransitionTable.map((row) =>
      isPlanAdvance(row) ? { ...row, outcome: { kind: "teleport", toNode: "research" } } : row,
    ),
    "no edge row": pipelineTransitionTable.filter((row) => !isPlanAdvance(row)),
  };
  for (const [breakage, transitionTable] of Object.entries(brokenTables)) {
    const run = await runDevpipe({ options: { transitionTable } });
    assert.equal(stageNames(run).includes("research"), false, `${breakage}\n${describeRun(run)}`);
    assert.match(run.outcome, /^(halt|error): /, `${breakage}\n${describeRun(run)}`);
  }
});

test("the second routing pass is a row: without the routing rows no second rating is asked, with them once, in full and --stages runs (AC11)", async () => {
  const { pipelineTransitionTable } = await import(transitionTableModulePath);
  const withoutRouting = pipelineTransitionTable.filter((row) => row.phase !== "routing");
  const researchWritesNothing = { plan: planWrites };
  for (const options of [{}, { onlyStages: ["plan", "research"] }]) {
    const routed = await runDevpipe({ stages: researchWritesNothing, options });
    assert.equal(routed.requirementsRatingCalls, 1, describeRun(routed));
    const unrouted = await runDevpipe({ stages: researchWritesNothing, options: { ...options, transitionTable: withoutRouting } });
    assert.equal(unrouted.requirementsRatingCalls, 0, describeRun(unrouted));
    assert.deepEqual(stageNames(unrouted), ["plan", "research"], describeRun(unrouted));
  }
});
