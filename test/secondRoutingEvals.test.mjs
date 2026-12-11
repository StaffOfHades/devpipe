import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// specs/0032 router evals: a task may rate a requirements document beside a given first rating.
// requirementsFile is relative to the evals directory (the tasks directory's parent).
const evalsModulePath = "../dist/evals.js";
const routerInputModulePath = "../dist/routerInput.js";
const committedTasksDirectory = join(dirname(fileURLToPath(import.meta.url)), "..", "evals", "tasks");
const tierOrder = ["trivial", "standard", "deep"];

const requirementsText = "# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp(value, low, high) bounds value to [low, high].\n";

function evalsDirectoryWith(tasks, requirementsFiles = { "requirements/clamp.md": requirementsText }) {
  const evalsDirectory = mkdtempSync(join(tmpdir(), "devpipe-eval-requirements-test-"));
  mkdirSync(join(evalsDirectory, "fixtures", "calculator"), { recursive: true });
  mkdirSync(join(evalsDirectory, "tasks"));
  mkdirSync(join(evalsDirectory, "requirements"));
  for (const [relativePath, content] of Object.entries(requirementsFiles)) writeFileSync(join(evalsDirectory, relativePath), content);
  for (const [evalName, task] of Object.entries(tasks)) {
    writeFileSync(join(evalsDirectory, "tasks", `${evalName}.json`), JSON.stringify(task));
  }
  return join(evalsDirectory, "tasks");
}

const requirementsTask = (extra = {}) => ({
  kind: "router",
  fixture: "calculator",
  taskDescription: "Add a clamp function constraining a number to an inclusive range.",
  expectedTier: "standard",
  firstTier: "deep",
  requirementsFile: "requirements/clamp.md",
  ...extra,
});

test("a router task with requirementsFile and firstTier loads and renders the requirements beside the labelled first rating (AC5, AC19)", { todo: true }, async () => {
  const { evalRouterInput, loadEvalDefinitions } = await import(evalsModulePath);
  const { renderRouterPrompt } = await import(routerInputModulePath);
  const [definition] = loadEvalDefinitions(evalsDirectoryWith({ "router-requirements-downgrade": requirementsTask() }));
  assert.equal(definition.kind, "router");
  assert.equal(definition.firstTier, "deep");
  const routerInput = evalRouterInput(definition);
  assert.equal(routerInput.givenContextLevel, 3);
  assert.equal(routerInput.ratedFileName, "requirements.md");
  const routerPrompt = renderRouterPrompt(routerInput);
  assert.match(routerPrompt, /^First rating: deep$/m);
  assert.match(routerPrompt, /^Requirements:$/m);
  assert.ok(routerPrompt.includes(requirementsText), "the requirements verbatim");
  assert.doesNotMatch(routerPrompt, /^Task:/m);
});

test("requirements longer than the 20000-char cap reach the router cut at the cap (AC5)", { todo: true }, async () => {
  const { evalRouterInput, loadEvalDefinitions } = await import(evalsModulePath);
  const { renderRouterPrompt, routerTicketCharacterCap } = await import(routerInputModulePath);
  const [definition] = loadEvalDefinitions(
    evalsDirectoryWith({ "router-requirements-long": requirementsTask() }, { "requirements/clamp.md": "r".repeat(25000) }),
  );
  const routerPrompt = renderRouterPrompt(evalRouterInput(definition));
  assert.ok(routerPrompt.includes("r".repeat(routerTicketCharacterCap)));
  assert.ok(!routerPrompt.includes("r".repeat(routerTicketCharacterCap + 1)));
});

test("malformed requirements tasks fail at load naming the file and the problem (AC19)", { todo: true }, async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const rejects = (task, pattern, requirementsFiles) =>
    assert.throws(() => loadEvalDefinitions(evalsDirectoryWith({ "router-bad": task }, requirementsFiles)), pattern);
  rejects(requirementsTask({ firstTier: "huge" }), /router-bad\.json: firstTier must be one of trivial\/standard\/deep, got "huge"/);
  rejects(requirementsTask({ firstTier: undefined }), /router-bad\.json: .*firstTier/);
  rejects(requirementsTask({ requirementsFile: undefined }), /router-bad\.json: .*requirementsFile/);
  rejects(requirementsTask({ requirementsFile: "requirements/absent.md" }), /router-bad\.json: .*requirementsFile.*not found/);
  rejects(requirementsTask({ ticket: { title: "Clamp", body: "Add clamp." } }), /router-bad\.json: .*(ticket.*requirementsFile|requirementsFile.*ticket)/);
});

test("a downgrade eval fails when the router keeps the first tier; upgrade and hold evals keep the one-over tolerance (AC18a)", { todo: true }, async () => {
  const { scoreRouterAnswer } = await import(evalsModulePath);
  assert.equal(scoreRouterAnswer("COMPLEXITY: deep", "standard", "deep").passed, false, "a hold fails a downgrade eval");
  assert.equal(scoreRouterAnswer("COMPLEXITY: standard", "trivial", "deep").passed, false, "one over fails a downgrade eval");
  assert.equal(scoreRouterAnswer("COMPLEXITY: standard", "standard", "deep").passed, true);
  assert.equal(scoreRouterAnswer("COMPLEXITY: trivial", "standard", "deep").passed, false, "under still fails");
  assert.equal(scoreRouterAnswer("COMPLEXITY: deep", "standard", "trivial").passed, true, "upgrade eval: one over passes");
  assert.equal(scoreRouterAnswer("COMPLEXITY: deep", "standard", "standard").passed, true, "hold eval: one over passes");
  assert.equal(scoreRouterAnswer("COMPLEXITY: deep", "standard").passed, true, "first-pass evals unchanged");
});

test("the committed router evals rate requirements in all three directions: a downgrade, an upgrade and a hold (AC18)", { todo: true }, async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const requirementsDefinitions = loadEvalDefinitions(committedTasksDirectory).filter(
    (definition) => definition.kind === "router" && definition.firstTier !== undefined,
  );
  const directions = new Set(
    requirementsDefinitions.map((definition) => Math.sign(tierOrder.indexOf(definition.expectedTier) - tierOrder.indexOf(definition.firstTier))),
  );
  assert.deepEqual([...directions].sort(), [-1, 0, 1]);
});
