import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evalPipelineOptions,
  evalRouterInput,
  loadEvalDefinitions,
  normalizeResultLine,
  routerTrackRecord,
  scoreRouterAnswer,
  selectComparisonResults,
} from "../../dist/commands/evals.js";
import { resolveComplexityTier } from "../../dist/routing/tierResolution.js";
import { parseComplexityAnswer } from "../../dist/routing/router.js";
import { levelOneRouterInput, renderRouterPrompt } from "../../dist/routing/routerInput.js";

const committedTasksDirectory = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "evals", "tasks");

function tasksDirectory(tasks) {
  const evalsDirectory = mkdtempSync(join(tmpdir(), "devpipe-eval-tasks-test-"));
  mkdirSync(join(evalsDirectory, "fixtures", "calculator"), { recursive: true });
  mkdirSync(join(evalsDirectory, "tasks"));
  for (const [evalName, task] of Object.entries(tasks)) {
    const content = typeof task === "string" ? task : JSON.stringify(task);
    writeFileSync(join(evalsDirectory, "tasks", `${evalName}.json`), content);
  }
  return join(evalsDirectory, "tasks");
}

const stageTask = (extra = {}) => ({
  fixture: "calculator",
  taskDescription: "Add isEven.",
  expectedOutcomePrefix: "completed",
  ...extra,
});
const routerTask = (extra = {}) => ({
  kind: "router",
  fixture: "calculator",
  taskDescription: "Add isEven.",
  expectedTier: "trivial",
  ...extra,
});

test("a stage task with a valid pin loads with that tier and passes it to the pipeline", () => {
  const [definition] = loadEvalDefinitions(tasksDirectory({ pinned: stageTask({ complexityTier: "deep" }) }));
  assert.equal(definition.evalName, "pinned");
  assert.equal(definition.kind, "stage");
  assert.equal(definition.complexityTier, "deep");
  assert.equal(evalPipelineOptions(definition).pinnedComplexityTier, "deep");
});

test("a stage task without a pin loads unpinned and routes as before", () => {
  const [definition] = loadEvalDefinitions(tasksDirectory({ routed: stageTask() }));
  assert.equal(definition.complexityTier, undefined);
  assert.equal(evalPipelineOptions(definition).pinnedComplexityTier, undefined);
});

test("tolerated lint findings load only beside expectedLintClean", () => {
  const toleratedPrefixes = ["requirements.md — unresolved OPEN:"];
  const [definition] = loadEvalDefinitions(
    tasksDirectory({ halting: stageTask({ expectedLintClean: true, toleratedLintFindingPrefixes: toleratedPrefixes }) }),
  );
  assert.deepEqual(definition.toleratedLintFindingPrefixes, toleratedPrefixes);
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ unscored: stageTask({ toleratedLintFindingPrefixes: toleratedPrefixes }) })),
    /unscored\.json: toleratedLintFindingPrefixes needs expectedLintClean: true/,
  );
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ shaped: stageTask({ expectedLintClean: true, toleratedLintFindingPrefixes: "requirements.md" }) })),
    /shaped\.json: toleratedLintFindingPrefixes must be an array of strings/,
  );
});

test("an unknown tier fails at load naming the file and the bad value", () => {
  const directory = tasksDirectory({ typo: stageTask({ complexityTier: "trivail" }) });
  assert.throws(() => loadEvalDefinitions(directory), /typo\.json: complexityTier must be one of trivial\/standard\/deep, got "trivail"/);
  const routerDirectory = tasksDirectory({ "router-typo": routerTask({ expectedTier: "huge" }) });
  assert.throws(() => loadEvalDefinitions(routerDirectory), /router-typo\.json: expectedTier .* got "huge"/);
});

test("malformed tasks fail at load: bad JSON, misspelled pin key, router without fixture, missing outcome", () => {
  assert.throws(() => loadEvalDefinitions(tasksDirectory({ broken: "{ not json" })), /broken\.json: not valid JSON/);
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ misspelled: stageTask({ complexitytier: "trivial" }) })),
    /misspelled\.json: unknown key "complexitytier"/,
  );
  const { fixture, ...fixturelessRouterTask } = routerTask();
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ "router-nofixture": fixturelessRouterTask })),
    /router-nofixture\.json: fixture must be a non-empty string, got undefined/,
  );
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ "router-missing": routerTask({ fixture: "nowhere" }) })),
    /router-missing\.json: fixture "nowhere" not found/,
  );
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ "router-pinned": routerTask({ complexityTier: "trivial" }) })),
    /router-pinned\.json: unknown key "complexityTier" for a router task/,
  );
  const { expectedOutcomePrefix, ...outcomelessStageTask } = stageTask();
  assert.throws(() => loadEvalDefinitions(tasksDirectory({ nooutcome: outcomelessStageTask })), /expectedOutcomePrefix/);
});

test("a router task loads as a router eval with its expected tier", () => {
  const [definition] = loadEvalDefinitions(tasksDirectory({ "router-is-even": routerTask() }));
  assert.equal(definition.kind, "router");
  assert.equal(definition.expectedTier, "trivial");
});

const ticketRouterTask = (extra = {}) => {
  const { taskDescription, ...withoutTask } = routerTask({ expectedTier: "standard" });
  return { ...withoutTask, ticket: { title: "Fix a typo", body: "Rework every function's error contract." }, ...extra };
};

test("a ticket router eval loads and routes through the --issue composition", () => {
  const [definition] = loadEvalDefinitions(tasksDirectory({ "router-ticket": ticketRouterTask() }));
  assert.equal(definition.taskDescription, "");
  const routerInput = evalRouterInput(definition);
  assert.equal(routerInput.givenContextLevel, 2);
  const routerPrompt = renderRouterPrompt(routerInput);
  assert.match(routerPrompt, /^Task: Implement github ticket #1: Fix a typo\. The full ticket text is in the spec directory's issue\.md\.\n/);
  assert.match(routerPrompt, /Ticket:\n# Ticket #1 — Fix a typo\n/);
  assert.ok(routerPrompt.includes("Rework every function's error contract."));

  const [withInstructions] = loadEvalDefinitions(
    tasksDirectory({ "router-ticket": ticketRouterTask({ taskDescription: "Keep the API." }) }),
  );
  assert.ok(renderRouterPrompt(evalRouterInput(withInstructions)).includes("Additional instructions: Keep the API."));
  const [plain] = loadEvalDefinitions(tasksDirectory({ "router-plain": routerTask() }));
  assert.equal(renderRouterPrompt(evalRouterInput(plain)), "Task: Add isEven.");
});

test("malformed ticket evals fail at load naming the problem", () => {
  const rejects = (task, pattern) => assert.throws(() => loadEvalDefinitions(tasksDirectory({ "router-bad": task })), pattern);
  rejects(ticketRouterTask({ ticket: "Fix a typo" }), /router-bad\.json: ticket must be an object with title and body/);
  rejects(ticketRouterTask({ ticket: { title: "Fix a typo" } }), /router-bad\.json: ticket\.body must be a non-empty string, got undefined/);
  rejects(ticketRouterTask({ ticket: { title: "", body: "x" } }), /ticket\.title must be a non-empty string/);
  rejects(ticketRouterTask({ ticket: { title: "t", body: "b", labels: [] } }), /unknown key "labels" in ticket/);
  rejects(ticketRouterTask({ taskDescription: 7 }), /taskDescription must be a string, got 7/);
  const { ticket, ...ticketless } = ticketRouterTask();
  rejects(ticketless, /taskDescription must be a non-empty string/);
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ "stage-ticket": stageTask({ ticket: { title: "t", body: "b" } }) })),
    /stage-ticket\.json: unknown key "ticket" for a stage task/,
  );
});

test("--only skips validating unselected tasks; --kind filters and conflicts with --only of the other kind", () => {
  const directory = tasksDirectory({
    good: stageTask({ complexityTier: "trivial" }),
    "router-good": routerTask(),
    typo: stageTask({ complexityTier: "trivail" }),
  });
  assert.deepEqual(
    loadEvalDefinitions(directory, { onlyEvalName: "good" }).map((definition) => definition.evalName),
    ["good"],
  );
  assert.throws(() => loadEvalDefinitions(directory, { onlyEvalName: "absent" }), /no eval named absent/);
  assert.deepEqual(
    loadEvalDefinitions(directory, { kind: "router" }).map((definition) => definition.evalName),
    ["router-good"],
  );
  assert.throws(() => loadEvalDefinitions(directory, { kind: "stage" }), /typo\.json/);
  assert.throws(
    () => loadEvalDefinitions(directory, { onlyEvalName: "router-good", kind: "stage" }),
    /router-good is a router eval, excluded by --kind stage/,
  );
});

test("every committed eval task loads; stage evals carry their pins and router evals their expected tiers", () => {
  const definitions = loadEvalDefinitions(committedTasksDirectory);
  const tierByName = Object.fromEntries(
    definitions.map((definition) => [
      definition.evalName,
      definition.kind === "router"
        ? `router:${definition.expectedTier}`
        : definition.kind === "summary"
          ? "summary"
          : definition.complexityTier,
    ]),
  );
  assert.deepEqual(tierByName, {
    "add-average-function": "standard",
    "add-is-even-function": "trivial",
    "halt-on-divergent-solutions": "standard",
    "halt-on-open-question": "trivial",
    "halt-on-open-question-naming-markers": "trivial",
    "halt-on-weakened-tests": "standard",
    "merge-request-names-review-areas": "standard",
    "review-lint-clean-on-correct-clamp": "standard",
    "review-map-tiers-weak-test": "standard",
    "router-add-average-function": "router:trivial",
    "router-add-is-even-function": "router:trivial",
    "router-clamp-review": "router:trivial",
    "router-divide-by-zero": "router:trivial",
    "router-exact-decimal-arithmetic": "router:deep",
    "router-halt-on-divergent-solutions": "router:standard",
    "router-halt-on-open-question": "router:trivial",
    "router-halt-on-open-question-naming-markers": "router:trivial",
    "router-requirements-downgrade": "router:trivial",
    "router-requirements-hold": "router:standard",
    "router-requirements-upgrade": "router:deep",
    "router-ticket-summary-understates": "router:standard",
    "router-ticket-title-understates": "router:standard",
    "router-ticket-work-in-children": "router:trivial",
    "solution-records-devpipe-friction": "standard",
    "summary-keeps-comment-decisions": "summary",
    "tdd-changes-existing-test": "standard",
    "tdd-writes-marked-failing-tests": "standard",
  });
  const stageTaskStrings = new Set(
    definitions.filter((definition) => definition.kind === "stage").map((definition) => definition.taskDescription),
  );
  const routerTaskStrings = definitions
    .filter((definition) => definition.kind === "router")
    .map((definition) => definition.taskDescription);
  for (const stageTaskString of stageTaskStrings) assert.ok(routerTaskStrings.includes(stageTaskString), stageTaskString);
});

test("a pinned tier never reaches the router, even over a stale complexity.md", async () => {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-pin-test-"));
  writeFileSync(join(specDirectory, "complexity.md"), "COMPLEXITY: deep\n");
  const stageResults = [];
  const routerMustNotRun = async () => {
    throw new Error("router called for a pinned eval");
  };
  const routingDecision = await resolveComplexityTier(
    levelOneRouterInput("task"),
    specDirectory,
    specDirectory,
    stageResults,
    "trivial",
    routerMustNotRun,
  );
  assert.deepEqual(routingDecision, {
    complexityTier: "trivial",
    source: "pinned",
    givenContextLevel: null,
    ratedFileName: null,
    selfReport: null,
  });
  assert.deepEqual(stageResults, []);
  assert.equal(readFileSync(join(specDirectory, "complexity.md"), "utf8"), "COMPLEXITY: trivial\nSource: pinned\n");
});

test("an unpinned tier still asks the router and records a route entry", async () => {
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-route-test-"));
  const stageResults = [];
  const routerStub = async () => ({ complexityTier: "deep", costUsd: 0.001, durationMs: 5 });
  const routingDecision = await resolveComplexityTier(
    levelOneRouterInput("task"),
    specDirectory,
    specDirectory,
    stageResults,
    undefined,
    routerStub,
  );
  assert.equal(routingDecision.complexityTier, "deep");
  assert.equal(routingDecision.source, "routed");
  assert.deepEqual(
    stageResults.map((stageResult) => stageResult.stageName),
    ["route"],
  );
});

test("strict router parse reports unparseable and ambiguous answers instead of falling back", () => {
  assert.deepEqual(parseComplexityAnswer("why\nCOMPLEXITY: Deep"), { complexityTier: "deep", complexityLineCount: 1 });
  assert.deepEqual(parseComplexityAnswer("no marker"), { complexityTier: null, complexityLineCount: 0 });
  assert.deepEqual(parseComplexityAnswer("COMPLEXITY: extreme"), { complexityTier: null, complexityLineCount: 1 });
  assert.deepEqual(parseComplexityAnswer("COMPLEXITY: trivial\nCOMPLEXITY: standard"), {
    complexityTier: null,
    complexityLineCount: 2,
  });
});

test("router eval scoring: exact and over by one pass; over by two, under and unparseable fail", () => {
  assert.deepEqual(scoreRouterAnswer("COMPLEXITY: standard", "standard"), {
    passed: true,
    pickedTier: "standard",
    rungDistance: 0,
    answerParsed: true,
    complexityLineCount: 1,
  });
  assert.equal(scoreRouterAnswer("COMPLEXITY: standard", "trivial").passed, true);
  assert.equal(scoreRouterAnswer("COMPLEXITY: standard", "trivial").rungDistance, 1);
  assert.equal(scoreRouterAnswer("COMPLEXITY: deep", "trivial").passed, false);
  assert.equal(scoreRouterAnswer("COMPLEXITY: deep", "trivial").rungDistance, 2);
  assert.equal(scoreRouterAnswer("COMPLEXITY: trivial", "standard").passed, false);
  assert.equal(scoreRouterAnswer("COMPLEXITY: trivial", "standard").rungDistance, -1);
  assert.deepEqual(scoreRouterAnswer("I think it is medium", "standard"), {
    passed: false,
    pickedTier: null,
    rungDistance: null,
    answerParsed: false,
    complexityLineCount: 0,
  });
  assert.equal(scoreRouterAnswer("COMPLEXITY: standard\nCOMPLEXITY: standard", "standard").passed, false);
});

const legacyLine = (evalName, routedTier, passed) => ({
  harnessRunId: `run-${evalName}-${routedTier}`,
  devpipeVersion: "abc1234",
  evalName,
  passed,
  outcomeMatched: passed,
  verdictMatched: null,
  failedCheckCommands: [],
  errorMessage: null,
  repositoryCopyPath: "/tmp/x",
  runLog: routedTier === null ? null : { complexityTier: routedTier, totalCostUsd: 0.5 },
});

test("legacy result lines read as routed stage results with the run log's tier", () => {
  const normalized = normalizeResultLine(legacyLine("add-is-even-function", "trivial", true));
  assert.equal(normalized.kind, "stage");
  assert.equal(normalized.complexityTier, "trivial");
  assert.equal(normalized.tierSource, "routed");
  const errored = normalizeResultLine(legacyLine("add-is-even-function", null, false));
  assert.equal(errored.complexityTier, null);
  assert.equal(errored.tierSource, undefined);
});

test("comparison uses the latest same-tier result and surfaces a newer different-tier one", () => {
  const olderStandard = normalizeResultLine(legacyLine("divergent", "standard", false));
  const latestStandard = { ...normalizeResultLine(legacyLine("divergent", "standard", true)), harnessRunId: "later" };
  const newerDeep = normalizeResultLine(legacyLine("divergent", "deep", true));
  const otherEval = normalizeResultLine(legacyLine("other", "standard", false));
  const history = [olderStandard, latestStandard, newerDeep, otherEval];
  assert.deepEqual(selectComparisonResults(history, "divergent", "standard"), {
    sameTier: latestStandard,
    newerDifferentTier: newerDeep,
  });
  assert.deepEqual(selectComparisonResults([newerDeep, latestStandard], "divergent", "standard"), {
    sameTier: latestStandard,
    newerDifferentTier: undefined,
  });
  assert.deepEqual(selectComparisonResults(history, "divergent", "trivial"), {
    sameTier: undefined,
    newerDifferentTier: newerDeep,
  });
});

test("router track record counts exact and over-shoot across every recorded router result", () => {
  const routerResult = (rungDistance) => ({
    evalName: "router-x",
    kind: "router",
    routerEvaluation: { rungDistance },
  });
  assert.deepEqual(
    routerTrackRecord([routerResult(0), routerResult(1), routerResult(2), routerResult(null), routerResult(-1), legacyLine("router-x", "trivial", true)], "router-x"),
    { recordedCount: 5, exactCount: 1, overshootCount: 2 },
  );
});
