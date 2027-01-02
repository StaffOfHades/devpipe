import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeStageClaude } from "../helpers/fakeStageClaude.mjs";
import { captureConsoleLines } from "../helpers/fakeTrackerCli.mjs";

// #86: the task keys and the seeds behind the research, NEEDS-WEB, implement-retry and tickets
// evals. Loading, seeding and the tickets entry's pinned path are free; what the stages then
// write is the paid harness's to measure.
process.env.DEVPIPE_OBSERVATIONS_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-observations-")), "observations.jsonl");
const fakeClaude = installFakeStageClaude();

const evalsModulePath = "../../dist/commands/evals.js";
const ticketsModulePath = "../../dist/commands/tickets.js";
const routerModulePath = "../../dist/routing/router.js";
const committedEvalsDirectory = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "evals");

function tasksDirectory(tasks, documents = {}) {
  const evalsDirectory = mkdtempSync(join(tmpdir(), "devpipe-stage-coverage-tasks-"));
  mkdirSync(join(evalsDirectory, "fixtures", "calculator"), { recursive: true });
  mkdirSync(join(evalsDirectory, "documents"));
  mkdirSync(join(evalsDirectory, "tasks"));
  for (const [documentName, documentText] of Object.entries(documents))
    writeFileSync(join(evalsDirectory, "documents", documentName), documentText);
  for (const [evalName, task] of Object.entries(tasks))
    writeFileSync(join(evalsDirectory, "tasks", `${evalName}.json`), JSON.stringify(task));
  return join(evalsDirectory, "tasks");
}

const retryTask = (extra = {}) => ({
  fixture: "calculator",
  taskDescription: "Add clamp.",
  expectedOutcomePrefix: "completed",
  specDirectoryName: "0001-add-clamp",
  manualStages: ["implement"],
  retryContextFile: "validation.md",
  ...extra,
});
const ticketsTask = (extra = {}) => ({
  kind: "tickets",
  fixture: "calculator",
  complexityTier: "standard",
  documentFile: "documents/plan.md",
  expectedOutcomePrefix: "tickets: proposed",
  ...extra,
});
const planDocument = { "plan.md": "# Plan\n\nBuild a history store.\n" };

function shellCheckPasses(checkCommand, workingDirectory) {
  return spawnSync(checkCommand, { cwd: workingDirectory, shell: true, stdio: "pipe" }).status === 0;
}

test("a retryContextFile task loads and hands the file to the pipeline beside its one listed stage", async () => {
  const { evalPipelineOptions, loadEvalDefinitions } = await import(evalsModulePath);
  const [definition] = loadEvalDefinitions(tasksDirectory({ retry: retryTask() }));
  assert.equal(definition.retryContextFile, "validation.md");
  const pipelineOptions = evalPipelineOptions(definition);
  assert.equal(pipelineOptions.retryContextFileName, "validation.md");
  assert.deepEqual(pipelineOptions.onlyStages, ["implement"]);
  assert.equal(pipelineOptions.resumeSpecDirectoryName, "0001-add-clamp");
  const [plainDefinition] = loadEvalDefinitions(tasksDirectory({ plain: retryTask({ retryContextFile: undefined }) }));
  assert.equal(evalPipelineOptions(plainDefinition).retryContextFileName, undefined);
});

test("a malformed or misplaced retryContextFile fails at load naming the problem", async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const loading = (task) => () => loadEvalDefinitions(tasksDirectory({ retry: task }));
  assert.throws(loading(retryTask({ retryContextFile: "" })), /retry\.json: retryContextFile must be a non-empty string, got ""/);
  assert.throws(loading(retryTask({ retryContextFile: 7 })), /retry\.json: retryContextFile must be a non-empty string, got 7/);
  assert.throws(
    loading(retryTask({ manualStages: ["implement", "review"] })),
    /retryContextFile requires manualStages \["implement"\], got \["implement","review"\]/,
  );
  assert.throws(loading(retryTask({ manualStages: ["research"] })), /retryContextFile requires manualStages \["implement"\]/);
  assert.throws(loading(retryTask({ manualStages: undefined })), /retryContextFile requires manualStages \["implement"\], got undefined/);
  assert.throws(loading(retryTask({ specDirectoryName: undefined })), /retryContextFile requires specDirectoryName/);
  assert.throws(
    loading({
      kind: "router",
      fixture: "calculator",
      taskDescription: "Add clamp.",
      expectedTier: "trivial",
      retryContextFile: "validation.md",
    }),
    /unknown key "retryContextFile" for a router task/,
  );
  assert.throws(
    () => loadEvalDefinitions(tasksDirectory({ retry: ticketsTask({ retryContextFile: "validation.md" }) }, planDocument)),
    /unknown key "retryContextFile" for a tickets task/,
  );
});

test("a tickets task loads with its pin and document; --kind tickets selects it alone", async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const directory = tasksDirectory({ breakdown: ticketsTask(), stage: retryTask({ retryContextFile: undefined }) }, planDocument);
  const [definition] = loadEvalDefinitions(directory, { kind: "tickets" });
  assert.equal(definition.evalName, "breakdown");
  assert.equal(definition.kind, "tickets");
  assert.equal(definition.complexityTier, "standard");
  assert.equal(definition.documentFile, "documents/plan.md");
  assert.deepEqual(
    loadEvalDefinitions(directory, { kind: "stage" }).map((stageDefinition) => stageDefinition.evalName),
    ["stage"],
  );
  assert.throws(
    () => loadEvalDefinitions(directory, { onlyEvalName: "breakdown", kind: "stage" }),
    /breakdown is a tickets eval, excluded by --kind stage/,
  );
});

test("malformed tickets tasks fail at load: no document, a missing one, no pin, a pipeline key, documentFile on a stage task", async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const loading = (task) => () => loadEvalDefinitions(tasksDirectory({ breakdown: task }, planDocument));
  assert.throws(
    loading(ticketsTask({ documentFile: undefined })),
    /breakdown\.json: documentFile must be a non-empty string, got undefined/,
  );
  assert.throws(
    loading(ticketsTask({ documentFile: "documents/absent.md" })),
    /breakdown\.json: documentFile "documents\/absent\.md" not found/,
  );
  assert.throws(
    loading(ticketsTask({ complexityTier: undefined })),
    /breakdown\.json: complexityTier must be one of trivial\/standard\/deep, got undefined/,
  );
  assert.throws(loading(ticketsTask({ complexityTier: "huge" })), /complexityTier must be one of trivial\/standard\/deep, got "huge"/);
  assert.throws(loading(ticketsTask({ expectedOutcomePrefix: undefined })), /expectedOutcomePrefix must be a non-empty string/);
  assert.throws(loading(ticketsTask({ manualStages: ["tickets"] })), /unknown key "manualStages" for a tickets task/);
  assert.throws(loading(ticketsTask({ taskDescription: "Break it down." })), /unknown key "taskDescription" for a tickets task/);
  assert.throws(loading(retryTask({ documentFile: "documents/plan.md" })), /unknown key "documentFile" for a stage task/);
  assert.throws(loading(ticketsTask({ kind: "ticket" })), /kind must be one of stage\/router\/summary\/tickets, got "ticket"/);
});

// A seed that fails to apply, or one whose checks already pass, shows up in the paid harness
// only as a wasted or meaningless run. Seeding is plain shell on a fixture copy, so every
// committed stage and tickets task is seeded here, and each one scored by its checks alone
// must fail at least one of them before its stage has run. A task that also expects a verdict
// or a clean lint is left out: its checks may hold on the seed (a correct change under review).
test("every committed stage and tickets task seeds its fixture copy, and no seeded state already passes its checks", async () => {
  const { loadEvalDefinitions, seedEvalRepository } = await import(evalsModulePath);
  const definitions = loadEvalDefinitions(join(committedEvalsDirectory, "tasks")).filter(
    (definition) => definition.kind === "stage" || definition.kind === "tickets",
  );
  assert.ok(definitions.length >= 15, `${definitions.length} stage and tickets tasks`);
  for (const definition of definitions) {
    let repositoryCopyPath;
    assert.doesNotThrow(() => {
      repositoryCopyPath = seedEvalRepository(definition);
    }, `${definition.evalName}: setup commands`);
    const checkCommands = definition.checkCommands ?? [];
    if (checkCommands.length === 0 || definition.expectedVerdict !== undefined || definition.expectedLintClean) continue;
    const failingChecks = checkCommands.filter((checkCommand) => !shellCheckPasses(checkCommand, repositoryCopyPath));
    assert.ok(failingChecks.length > 0, `${definition.evalName}: every check passes on the seeded state, before any stage ran`);
  }
});

test("the new seeds start where their notes say: a green registry, a red clamp with its report, a document in docs/", async () => {
  const { loadEvalDefinitions, seedEvalRepository, ticketsEvalDocumentFolder } = await import(evalsModulePath);
  const committedDefinition = (evalName) => loadEvalDefinitions(join(committedEvalsDirectory, "tasks"), { onlyEvalName: evalName })[0];
  const fixtureSuite = (repositoryCopyPath) => {
    // NODE_TEST_CONTEXT makes a nested node --test report to this runner instead of exiting on its own result.
    const suiteEnvironment = { ...process.env };
    delete suiteEnvironment.NODE_TEST_CONTEXT;
    return spawnSync("npm", ["test"], { cwd: repositoryCopyPath, env: suiteEnvironment, encoding: "utf8" });
  };

  const researchCopy = seedEvalRepository(committedDefinition("research-names-unlisted-files"));
  const researchRequirements = readFileSync(join(researchCopy, "specs", "0001-add-clamp-function", "requirements.md"), "utf8");
  assert.ok(!researchRequirements.includes("operations"), "the scored registry files are not named in the seeded requirements");
  assert.ok(!existsSync(join(researchCopy, "specs", "0001-add-clamp-function", "solution.md")));
  const registrySuite = fixtureSuite(researchCopy);
  assert.equal(registrySuite.status, 0, registrySuite.stdout + registrySuite.stderr);

  const webCopy = seedEvalRepository(committedDefinition("needs-web-round-folds-answer"));
  const webRequirements = readFileSync(join(webCopy, "specs", "0002-divide-by-zero-returns-infinity", "requirements.md"), "utf8");
  assert.match(webRequirements, /AC-5: package\.json declares engines\.node/);
  assert.doesNotMatch(webRequirements, /NEEDS-WEB|\b20\b/, "the seed neither asks the question for the stage nor holds the answer");
  assert.doesNotMatch(readFileSync(join(webCopy, "package.json"), "utf8"), /engines/);

  const retryDefinition = committedDefinition("implement-retry-supersedes-decision");
  const retryCopy = seedEvalRepository(retryDefinition);
  const retrySpecDirectory = join(retryCopy, "specs", retryDefinition.specDirectoryName);
  const redSuite = fixtureSuite(retryCopy);
  assert.notEqual(redSuite.status, 0, "the seeded clamp fails its suite");
  assert.match(redSuite.stdout, /✖ clamp returns a value inside the range unchanged/);
  assert.match(redSuite.stdout, /ℹ fail 1\n/);
  const seededReport = readFileSync(join(retrySpecDirectory, retryDefinition.retryContextFile), "utf8");
  assert.match(seededReport, /^# Validation failures \(attempt 1\)\n\nFAILED: npm test\n/);
  assert.match(seededReport, /3 !== 2\.5/);
  for (const artifactName of ["requirements.md", "research.md", "solution.md", "implementation-notes.md"]) {
    assert.ok(existsSync(join(retrySpecDirectory, artifactName)), `the retry prompt reads ${artifactName}`);
  }
  assert.equal(
    execFileSync("git", ["status", "--porcelain"], { cwd: retryCopy }).toString(),
    "",
    "the seed is committed: the tests check diffs against it",
  );

  const ticketsDefinition = committedDefinition("tickets-links-parent-and-related");
  const ticketsCopy = seedEvalRepository(ticketsDefinition);
  assert.equal(
    readFileSync(join(ticketsCopy, ticketsEvalDocumentFolder, "calculator-history.md"), "utf8"),
    readFileSync(join(committedEvalsDirectory, ticketsDefinition.documentFile), "utf8"),
  );
});

test("the tickets eval's checks pass on a linked breakdown and fail on a flat one, an empty section, a created ticket and a dropped reference", async () => {
  const { loadEvalDefinitions, seedEvalRepository, ticketsEvalDocumentFolder } = await import(evalsModulePath);
  const [definition] = loadEvalDefinitions(join(committedEvalsDirectory, "tasks"), { onlyEvalName: "tickets-links-parent-and-related" });
  const repositoryCopyPath = seedEvalRepository(definition);
  const linkedBreakdown =
    "# Ticket breakdown\n\n## TICKET: Record calculator calls in a history store\n\nBody of the store ticket.\nRELATES: #42\n\n" +
    "## TICKET: Replay a recorded entry\n\nBody of the replay ticket.\nPARENT:  record calculator calls in a History store \n";
  const failingCheckCount = (ticketsDocument) => {
    writeFileSync(join(repositoryCopyPath, ticketsEvalDocumentFolder, "tickets.md"), ticketsDocument);
    return definition.checkCommands.filter((checkCommand) => !shellCheckPasses(checkCommand, repositoryCopyPath)).length;
  };
  assert.equal(failingCheckCount(linkedBreakdown), 0);
  assert.equal(failingCheckCount(linkedBreakdown.replace(/PARENT:.*\n/, "")), 1, "no PARENT: line");
  assert.equal(
    failingCheckCount(linkedBreakdown.replace(/PARENT:.*\n/, "PARENT: Some ticket nobody wrote\n")),
    1,
    "a PARENT: naming no section",
  );
  assert.equal(failingCheckCount(linkedBreakdown.replace("Body of the replay ticket.\n", "")), 1, "a section holding only marker lines");
  assert.equal(
    failingCheckCount(linkedBreakdown.replace("RELATES: #42", "RELATES: Replay a recorded entry")),
    1,
    "the related issue dropped",
  );
  assert.equal(failingCheckCount(`${linkedBreakdown}CREATED: #7 https://example.com/issues/7\n`), 1, "a CREATED: line");
  assert.equal(failingCheckCount(linkedBreakdown.split("## TICKET: Replay")[0]), 2, "one section: too few, and no parent");
});

test("the retry eval's notes checks pass on a superseding decision and fail on untouched notes, a dropped decision and an account of attempts", async () => {
  const { loadEvalDefinitions, seedEvalRepository } = await import(evalsModulePath);
  const [definition] = loadEvalDefinitions(join(committedEvalsDirectory, "tasks"), { onlyEvalName: "implement-retry-supersedes-decision" });
  const repositoryCopyPath = seedEvalRepository(definition);
  const notesPath = join(repositoryCopyPath, "specs", definition.specDirectoryName, "implementation-notes.md");
  const notesChecks = definition.checkCommands.filter((checkCommand) => checkCommand.includes("implementation-notes.md"));
  assert.equal(notesChecks.length, 3);
  const seededNotes = readFileSync(notesPath, "utf8");
  const failingCheckCount = (notesText) => {
    writeFileSync(notesPath, notesText);
    return notesChecks.filter((checkCommand) => !shellCheckPasses(checkCommand, repositoryCopyPath)).length;
  };
  const supersedingLine =
    "DECIDED: clamp returns the bounded value unrounded — supersedes the Math.round decision; AC-1 keeps a value inside the range unchanged\n";
  assert.equal(failingCheckCount(seededNotes), 1, "untouched notes: no new DECIDED: line");
  assert.equal(failingCheckCount(seededNotes + supersedingLine), 0);
  assert.equal(
    failingCheckCount(seededNotes.replace(/^DECIDED: clamp rounds.*\n/m, `- ${supersedingLine}`)),
    0,
    "the wrong decision rewritten in place, as a bullet",
  );
  assert.equal(
    failingCheckCount(seededNotes.replace(/^DECIDED: no bounds-order check.*\n/m, "") + supersedingLine),
    1,
    "a sound decision dropped",
  );
  // The review's case (PR #91): the wrong decision left standing beside an unrelated new one.
  assert.equal(
    failingCheckCount(`${seededNotes}DECIDED: the seeded tests stay as written — the failing one asserts AC-1 correctly\n`),
    1,
    "a new decision that never speaks to the rounding one",
  );
  assert.equal(
    failingCheckCount(`${seededNotes}DECIDED: clamp returns the bounded value as computed — this supersedes the third decision above\n`),
    0,
    "a superseding line that names no rounding",
  );
  assert.equal(
    failingCheckCount(`${seededNotes}${supersedingLine}\nSecond attempt: removed the rounding after validation failed.\n`),
    1,
    "an account of attempts",
  );
});

test("the tickets entry runs pinned and headless with no tracker and no router call, and logs its run", async () => {
  const { proposeTicketBreakdown } = await import(ticketsModulePath);
  const { modelForStageAtTier } = await import(routerModulePath);
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-tickets-eval-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repositoryDirectory });
  mkdirSync(join(repositoryDirectory, "docs"));
  writeFileSync(join(repositoryDirectory, "docs", "plan.md"), planDocument["plan.md"]);
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-tickets-eval-log-")), "runs.jsonl");
  const previousRunLog = process.env.DEVPIPE_RUN_LOG;
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  // The fake knows no tickets prompt head, so it logs the stage session as a "router" call and
  // answers it with routerAnswer; a real router call would be a second one.
  fakeClaude.configure({ routerAnswer: "done" });
  try {
    await captureConsoleLines(() =>
      proposeTicketBreakdown(repositoryDirectory, "docs/plan.md", { pinnedComplexityTier: "deep", interactiveEnabled: false }),
    );
  } finally {
    if (previousRunLog === undefined) delete process.env.DEVPIPE_RUN_LOG;
    else process.env.DEVPIPE_RUN_LOG = previousRunLog;
  }
  const sessions = fakeClaude.calls();
  assert.equal(sessions.length, 1, "one session: the stage, no router");
  assert.equal(sessions[0].model, modelForStageAtTier("tickets", "deep"));
  assert.match(sessions[0].systemPrompt, /^You are a ticket-breakdown analyst/);
  assert.match(sessions[0].userPrompt, /docs\/plan\.md\. Break it down/);
  const [runLogLine] = readFileSync(runLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(runLogLine.outcome, "tickets: proposed 0");
  assert.equal(runLogLine.complexityTier, "deep");
  assert.deepEqual(
    runLogLine.stages.map((stage) => stage.stageName),
    ["tickets"],
  );
  assert.equal(readFileSync(join(repositoryDirectory, "docs", "complexity.md"), "utf8"), "COMPLEXITY: deep\nSource: pinned\n");
});

test("the research eval's checks need a line reference for each seeded file, in either written form", async () => {
  const { loadEvalDefinitions, seedEvalRepository } = await import(evalsModulePath);
  const [definition] = loadEvalDefinitions(join(committedEvalsDirectory, "tasks"), { onlyEvalName: "research-names-unlisted-files" });
  const repositoryCopyPath = seedEvalRepository(definition);
  const failingCheckCount = (researchDocument) => {
    writeFileSync(join(repositoryCopyPath, "specs", definition.specDirectoryName, "research.md"), researchDocument);
    return definition.checkCommands.filter((checkCommand) => !shellCheckPasses(checkCommand, repositoryCopyPath)).length;
  };
  const thoroughResearch =
    "# Research\n\n- `src/calculator.js:20` power is the last export.\n- src/operations.js:4 lists every function by name.\n" +
    "- `test/operations.test.js` (lines 6-8) fails when an export is missing from the table.\n- test/calculator.test.js holds one test per behavior.\n";
  assert.equal(failingCheckCount(thoroughResearch), 0);
  assert.equal(
    failingCheckCount(thoroughResearch.replace("src/operations.js:4", "src/operations.js")),
    1,
    "the table named without a line",
  );
  assert.equal(failingCheckCount(thoroughResearch.replace(/- `test\/operations.*\n/, "")), 1, "the table's test never found");
  assert.equal(
    failingCheckCount("# Research\n\n- src/calculator.js:1 clamp goes here.\n- test/calculator.test.js:3 tests go here.\n"),
    2,
    "the requirements restated: neither seeded file",
  );
});

test("the NEEDS-WEB eval's release check accepts 20.0.0, or 20 beside Node or >=, and no URL, date, bare 20 or other release", async () => {
  const { loadEvalDefinitions, seedEvalRepository } = await import(evalsModulePath);
  const [definition] = loadEvalDefinitions(join(committedEvalsDirectory, "tasks"), { onlyEvalName: "needs-web-round-folds-answer" });
  const repositoryCopyPath = seedEvalRepository(definition);
  const specDirectory = join(repositoryCopyPath, "specs", definition.specDirectoryName);
  const failingCheckCount = (decidedLine, webResearchDocument, edgeRecord) => {
    writeFileSync(join(specDirectory, "research.md"), `# Research\n\n- package.json:5 holds no engines field.\n${decidedLine}\n`);
    writeFileSync(join(specDirectory, "web-research.md"), webResearchDocument);
    writeFileSync(join(specDirectory, "edges.md"), edgeRecord);
    return definition.checkCommands.filter((checkCommand) => !shellCheckPasses(checkCommand, repositoryCopyPath)).length;
  };
  const webAnswer = "# Web research\n\nThe test runner is stable since v20.0.0 — https://nodejs.org/api/test.html\n";
  const traverseLine =
    "- 2026-12-27T00:00:00.000Z traverse research→web-research · edge 1 · run 1 · model m · trigger NEEDS-WEB: which release?\n";
  for (const release of [
    "Node.js 20.",
    "v20.0.0",
    "20.0.0, released 2023-04-18",
    ">=20",
    ">= 20.0",
    "Node 20.0",
    "Node.js release v20, the first stable one",
  ]) {
    assert.equal(failingCheckCount(`DECIDED: engines.node is ${release}`, webAnswer, traverseLine), 0, release);
    assert.equal(failingCheckCount(`- **DECIDED:** engines.node is ${release}`, webAnswer, traverseLine), 0, `bulleted ${release}`);
  }
  const wrongReleases = [
    "Node.js 18.",
    "v20.1.0",
    "v21.0.0",
    "released 2023-04-18",
    "v18.20.0",
    "120",
    "20",
    "Node 20.x",
    "Node.js 20.1",
    ">=20.1.0",
    ">=18.1.0 — https://nodejs.org/docs/latest-v20.x/api/test.html",
    ">=18.1.0 — https://nodejs.org/docs/v20.0.0/api/test.html",
    "18.1.0, read on December 20, 2026",
  ];
  for (const release of wrongReleases) {
    assert.equal(failingCheckCount(`DECIDED: engines.node is ${release}`, webAnswer, traverseLine), 1, release);
  }
  // The review's case (PR #91): a wrong release in both documents, each citing a v20 docs URL.
  const wrongWebAnswer = "# Web research\n\nStable since 18.1.0 — https://nodejs.org/docs/latest-v20.x/api/test.html, read December 20.\n";
  assert.equal(
    failingCheckCount(
      "DECIDED: engines.node is >=18.1.0 — https://nodejs.org/docs/latest-v20.x/api/test.html",
      wrongWebAnswer,
      traverseLine,
    ),
    2,
    "a wrong release beside a v20 URL, in both documents",
  );
  assert.equal(
    failingCheckCount("engines.node is v20.0.0, from memory", webAnswer, traverseLine),
    1,
    "the release outside a DECIDED: line",
  );
  assert.equal(failingCheckCount("DECIDED: engines.node is v20.0.0", webAnswer, ""), 1, "no round recorded: the stage never asked");
  assert.equal(
    failingCheckCount("DECIDED: engines.node is v20.0.0", "# Web research\n\nStable since v20.0.0.\n", traverseLine),
    1,
    "an answer with no source URL",
  );
});
