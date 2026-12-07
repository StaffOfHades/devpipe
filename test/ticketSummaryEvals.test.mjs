import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { markdownSection } from "./helpers/fakeTrackerCli.mjs";

// specs/0031 AC8: a `summary` eval kind runs the summary call on a fixture issue.md (+ extras)
// and scores kept phrases, invented phrases and the 66% ratio; a router task may carry a
// `ticketSummary` the router rates as issue-summary.md. Load, validation and scoring are free.
const evalsModulePath = "../dist/evals.js";
const commandLineModulePath = "../dist/commandLine.js";
const routerInputModulePath = "../dist/routerInput.js";
const evalsRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "evals");

const fixtureIssueText = "# Ticket #1 — Cap links\n\nTracker: github\nURL: https://github.com/example/calculator/issues/1\n\nBody.\n";

function tasksDirectory(tasks) {
  const evalsDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-eval-tasks-"));
  mkdirSync(join(evalsDirectory, "fixtures", "calculator"), { recursive: true });
  mkdirSync(join(evalsDirectory, "fixtures", "tickets", "cap-links"), { recursive: true });
  writeFileSync(join(evalsDirectory, "fixtures", "tickets", "cap-links", "issue.md"), fixtureIssueText);
  mkdirSync(join(evalsDirectory, "fixtures", "tickets", "no-issue"), { recursive: true });
  mkdirSync(join(evalsDirectory, "tasks"));
  for (const [evalName, task] of Object.entries(tasks)) {
    writeFileSync(join(evalsDirectory, "tasks", `${evalName}.json`), JSON.stringify(task));
  }
  return join(evalsDirectory, "tasks");
}

const summaryTask = (extra = {}) => ({
  kind: "summary",
  fixture: "tickets/cap-links",
  requiredPhrases: ["cap of 20"],
  forbiddenPhrases: ["cap of 50"],
  ...extra,
});
const stageTask = { fixture: "calculator", taskDescription: "Add isEven.", expectedOutcomePrefix: "completed" };
const routerTask = { kind: "router", fixture: "calculator", taskDescription: "Add isEven.", expectedTier: "trivial" };

test("a summary task loads as a summary eval with its fixture and phrases, no task description needed (AC8)", { todo: true }, async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const [definition] = loadEvalDefinitions(tasksDirectory({ "summary-cap-links": summaryTask() }));
  assert.equal(definition.evalName, "summary-cap-links");
  assert.equal(definition.kind, "summary");
  assert.equal(definition.fixture, "tickets/cap-links");
  assert.deepEqual(definition.requiredPhrases, ["cap of 20"]);
  assert.deepEqual(definition.forbiddenPhrases, ["cap of 50"]);
});

test("malformed summary tasks fail at load naming the problem (AC8)", { todo: true }, async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const malformedTasks = {
    "missing-required": [summaryTask({ requiredPhrases: undefined }), /requiredPhrases/],
    "empty-required": [summaryTask({ requiredPhrases: [] }), /requiredPhrases/],
    "non-string-phrase": [summaryTask({ forbiddenPhrases: [7] }), /forbiddenPhrases/],
    "stage-key": [summaryTask({ expectedOutcomePrefix: "completed" }), /unknown key "expectedOutcomePrefix"/],
    "fixture-without-issue": [summaryTask({ fixture: "tickets/no-issue" }), /issue\.md/],
  };
  for (const [evalName, [task, problemPattern]] of Object.entries(malformedTasks)) {
    assert.throws(
      () => loadEvalDefinitions(tasksDirectory({ [evalName]: JSON.parse(JSON.stringify(task)) })),
      (error) => error.message.includes(`${evalName}.json`) && problemPattern.test(error.message),
      evalName,
    );
  }
});

test("--kind summary selects only summary evals, and the other kinds exclude them (AC8)", { todo: true }, async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const { takeEvalKindFlag } = await import(commandLineModulePath);
  const directory = tasksDirectory({ "a-stage": stageTask, "b-router": routerTask, "c-summary": summaryTask() });
  assert.deepEqual(loadEvalDefinitions(directory, { kind: "summary" }).map((definition) => definition.evalName), ["c-summary"]);
  assert.deepEqual(loadEvalDefinitions(directory, { kind: "router" }).map((definition) => definition.evalName), ["b-router"]);
  assert.deepEqual(loadEvalDefinitions(directory, { kind: "stage" }).map((definition) => definition.evalName), ["a-stage"]);
  assert.equal(takeEvalKindFlag(["--kind", "summary"]), "summary");
});

test("summary scoring passes only with every required phrase kept, no forbidden phrase, non-blank text and at most 66% of the input (AC4, AC4c)", { todo: true }, async () => {
  const { scoreTicketSummary } = await import(evalsModulePath);
  const expectations = { requiredPhrases: ["Cap of 20", "open: who owns it"], forbiddenPhrases: ["cap of 50"] };
  const keptText = "The cap of 20 stands. OPEN: who owns it?";
  assert.deepEqual(scoreTicketSummary(keptText, 100, expectations), {
    passed: true,
    missingPhrases: [],
    forbiddenPhrasesFound: [],
    reductionRatio: keptText.length / 100,
  });
  const missing = scoreTicketSummary("The cap of 20 stands.", 100, expectations);
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.missingPhrases, ["open: who owns it"]);
  const invented = scoreTicketSummary(`${keptText} A cap of 50 too.`, 100, expectations);
  assert.equal(invented.passed, false);
  assert.deepEqual(invented.forbiddenPhrasesFound, ["cap of 50"]);
  assert.equal(scoreTicketSummary(keptText, 60, expectations).passed, false, "over 66% of the input fails");
  assert.equal(scoreTicketSummary(`${keptText}${" ".repeat(66 - keptText.length)}`, 100, expectations).passed, true, "exactly 66% passes");
  assert.equal(scoreTicketSummary("   ", 100, { requiredPhrases: [" "] }).passed, false, "blank text fails");
});

test("a router task with ticketSummary rates the summary under `Ticket summary:` with the ticket's own pointer; it requires a ticket (AC8, AC5b)", { todo: true }, async () => {
  const { loadEvalDefinitions, evalRouterInput } = await import(evalsModulePath);
  const { renderRouterPrompt } = await import(routerInputModulePath);
  const ticket = { title: "Tweak a message", body: "Rework every function's error contract." };
  const ticketSummary = "## Goal\n\nOne CalculatorError type across every function.\n";
  const [summaryDefinition] = loadEvalDefinitions(tasksDirectory({ "router-summary": { ...routerTask, taskDescription: "", ticket, ticketSummary } }));
  const [ticketDefinition] = loadEvalDefinitions(tasksDirectory({ "router-ticket": { ...routerTask, taskDescription: "", ticket } }));
  const summaryInput = evalRouterInput(summaryDefinition);
  assert.equal(summaryInput.ratedFileName, "issue-summary.md");
  assert.equal(summaryInput.ticketMarkdown, ticketSummary);
  assert.equal(summaryInput.taskText, evalRouterInput(ticketDefinition).taskText);
  assert.equal(evalRouterInput(ticketDefinition).ratedFileName, "issue.md", "a ticket router eval rates issue.md, as a run would");
  const routerPrompt = renderRouterPrompt(summaryInput);
  assert.ok(routerPrompt.includes(`Ticket summary:\n${ticketSummary}`), routerPrompt);
  assert.ok(!routerPrompt.includes(ticket.body), "the summary replaces the ticket text");
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ "router-summary-alone": { ...routerTask, ticketSummary } })),
    /router-summary-alone\.json.*ticket/,
  );
});

test("the committed evals hold a summary eval whose kept phrases include a comment's and whose forbidden phrases are absent from its input, and a summary-shaped router eval (AC8)", { todo: true }, async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const summaryDefinitions = loadEvalDefinitions(join(evalsRoot, "tasks"), { kind: "summary" });
  assert.ok(summaryDefinitions.length >= 1, "at least one committed summary eval");
  for (const definition of summaryDefinitions) {
    const fixtureDirectory = join(evalsRoot, "fixtures", definition.fixture);
    const issueText = readFileSync(join(fixtureDirectory, "issue.md"), "utf8");
    const extrasPath = join(fixtureDirectory, "issue-extras.md");
    const inputText = (issueText + (existsSync(extrasPath) ? readFileSync(extrasPath, "utf8") : "")).toLowerCase();
    for (const phrase of definition.requiredPhrases) assert.ok(inputText.includes(phrase.toLowerCase()), `${definition.evalName}: "${phrase}" is in the input`);
    for (const phrase of definition.forbiddenPhrases ?? []) assert.ok(!inputText.includes(phrase.toLowerCase()), `${definition.evalName}: "${phrase}" is not in the input`);
    const commentsText = (markdownSection(issueText, "Comments") ?? "").toLowerCase();
    assert.ok(
      definition.requiredPhrases.some((phrase) => commentsText.includes(phrase.toLowerCase())),
      `${definition.evalName}: a kept phrase comes from the comments`,
    );
    assert.ok((definition.forbiddenPhrases ?? []).length >= 1, `${definition.evalName}: checks for invention`);
  }
  const routerDefinitions = loadEvalDefinitions(join(evalsRoot, "tasks"), { kind: "router" });
  assert.ok(routerDefinitions.some((definition) => typeof definition.ticketSummary === "string"), "a summary-shaped router eval");
});
