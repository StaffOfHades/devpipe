import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

const observationsModulePath = "../../dist/run/observations.js";
const specRepositoryModulePath = "../../dist/specification/specRepository.js";
const hooksModulePath = "../../dist/stage/hooks.js";
const specFormatModulePath = "../../dist/specification/specFormat.js";
const specLintModulePath = "../../dist/specification/specLint.js";
const evalsModulePath = "../../dist/commands/evals.js";
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function freshObservationsLogPath() {
  const observationsLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-observations-log-")), "observations.jsonl");
  process.env.DEVPIPE_OBSERVATIONS_LOG = observationsLogPath;
  return observationsLogPath;
}

function observationsLogLines(observationsLogPath) {
  if (!existsSync(observationsLogPath)) return [];
  return readFileSync(observationsLogPath, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

function plainWorkingFolder() {
  return realpathSync(mkdtempSync(join(tmpdir(), "devpipe-observations-folder-")));
}

// A checkout plus a working spec folder that is its own repository, as a run has.
async function checkoutWithSpecRepository() {
  const { ensureSpecRepository } = await import(specRepositoryModulePath);
  const checkoutDirectory = realpathSync(mkdtempSync(join(tmpdir(), "devpipe-observations-checkout-")));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  const specDirectory = join(checkoutDirectory, "specs", "0001-add-thing");
  ensureSpecRepository(checkoutDirectory, specDirectory);
  return { checkoutDirectory, specDirectory };
}

// The real checkpoint hook writes the commit a stage's Write/Edit produces.
async function appendAsStage(stageName, checkoutDirectory, specDirectory, observationLine) {
  const { createGitCheckpointHook } = await import(hooksModulePath);
  const observationsFilePath = join(specDirectory, "observations.md");
  appendFileSync(observationsFilePath, `${observationLine}\n`);
  await createGitCheckpointHook(stageName, checkoutDirectory, specDirectory, false)({ tool_input: { file_path: observationsFilePath } });
}

test("the observations log is DEVPIPE_OBSERVATIONS_LOG when set, else observations.jsonl under ~/.devpipe", async () => {
  const { observationsLogFilePath } = await import(observationsModulePath);
  const previousLogPath = process.env.DEVPIPE_OBSERVATIONS_LOG;
  const previousDevpipeHome = process.env.DEVPIPE_HOME;
  try {
    process.env.DEVPIPE_OBSERVATIONS_LOG = "/elsewhere/observations-override.jsonl";
    assert.equal(observationsLogFilePath(), "/elsewhere/observations-override.jsonl");
    delete process.env.DEVPIPE_OBSERVATIONS_LOG;
    delete process.env.DEVPIPE_HOME;
    assert.equal(observationsLogFilePath(), join(homedir(), ".devpipe", "observations.jsonl"));
  } finally {
    if (previousLogPath === undefined) delete process.env.DEVPIPE_OBSERVATIONS_LOG;
    else process.env.DEVPIPE_OBSERVATIONS_LOG = previousLogPath;
    process.env.DEVPIPE_HOME = previousDevpipeHome;
  }
});

test("a missing or empty observations.md harvests nothing and creates no log", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const workingFolder = plainWorkingFolder();
  const harvestOptions = {
    workingFolder,
    specName: "0001-add-thing",
    stageName: "plan",
    modelIdentifier: "claude-sonnet-5-5",
    repositoryPath: "/repo",
    attributeWritersByCheckpointCommits: false,
  };

  harvestObservations(harvestOptions);
  writeFileSync(join(workingFolder, "observations.md"), "");
  harvestObservations(harvestOptions);
  writeFileSync(join(workingFolder, "observations.md"), "\n\n");
  harvestObservations(harvestOptions);

  assert.equal(existsSync(observationsLogPath), false);
});

test("a harvest appends each observation line once, verbatim, with id, date, spec, stage, model and repository", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const workingFolder = plainWorkingFolder();
  writeFileSync(
    join(workingFolder, "observations.md"),
    "- gate: the review map cap halted a two-file change\n\n- tool: tickets has no Bash to count lines\n",
  );
  const harvestedAt = Date.now();

  harvestObservations({
    workingFolder,
    specName: "mr-42",
    stageName: "review",
    modelIdentifier: "claude-opus-5-5",
    repositoryPath: "/repo/checkout",
    attributeWritersByCheckpointCommits: false,
  });

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.equal(loggedLines.length, 2, JSON.stringify(loggedLines));
  assert.deepEqual(
    loggedLines.map((loggedLine) => loggedLine.text),
    ["- gate: the review map cap halted a two-file change", "- tool: tickets has no Bash to count lines"],
  );
  for (const loggedLine of loggedLines) {
    assert.equal(loggedLine.kind, "observation");
    assert.match(loggedLine.id, /^[0-9a-f]{10}$/);
    assert.equal(loggedLine.spec, "mr-42");
    assert.equal(loggedLine.stage, "review");
    assert.equal(loggedLine.model, "claude-opus-5-5");
    assert.equal(loggedLine.repository, "/repo/checkout");
    assert.ok(Date.parse(loggedLine.date) >= harvestedAt - 1000, loggedLine.date);
  }
  assert.notEqual(loggedLines[0].id, loggedLines[1].id);
});

test("a later harvest appends only the lines added since, never one already logged", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const workingFolder = plainWorkingFolder();
  const observationsFilePath = join(workingFolder, "observations.md");
  const harvestAs = (stageName) =>
    harvestObservations({
      workingFolder,
      specName: "docs",
      stageName,
      modelIdentifier: "claude-sonnet-5-5",
      repositoryPath: "/repo",
      attributeWritersByCheckpointCommits: false,
    });

  writeFileSync(observationsFilePath, "first friction\n");
  harvestAs("tickets");
  harvestAs("tickets");
  appendFileSync(observationsFilePath, "second friction\n");
  harvestAs("tickets");

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.deepEqual(
    loggedLines.map((loggedLine) => loggedLine.text),
    ["first friction", "second friction"],
  );
});

test("a resumed run's harvest, in a new process, skips every line an earlier process logged", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const workingFolder = plainWorkingFolder();
  writeFileSync(join(workingFolder, "observations.md"), "logged before the halt\n");
  const harvestOptions = {
    workingFolder,
    specName: "0001-add-thing",
    stageName: "research",
    modelIdentifier: "claude-sonnet-5-5",
    repositoryPath: "/repo",
    attributeWritersByCheckpointCommits: false,
  };
  const observationsModuleUrl = new URL(observationsModulePath, import.meta.url).href;
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { harvestObservations } = await import(${JSON.stringify(observationsModuleUrl)}); ` +
        `harvestObservations(${JSON.stringify(harvestOptions)});`,
    ],
    { env: { ...process.env, DEVPIPE_OBSERVATIONS_LOG: observationsLogPath }, stdio: "pipe" },
  );
  assert.equal(observationsLogLines(observationsLogPath).length, 1, "the first process logged the line");

  appendFileSync(join(workingFolder, "observations.md"), "written after the resume\n");
  harvestObservations({ ...harvestOptions, stageName: "solution" });

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.deepEqual(
    loggedLines.map((loggedLine) => [loggedLine.text, loggedLine.stage]),
    [
      ["logged before the halt", "research"],
      ["written after the resume", "solution"],
    ],
  );
});

test("identical lines are separate entries, each logged exactly once", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const workingFolder = plainWorkingFolder();
  const observationsFilePath = join(workingFolder, "observations.md");
  const harvestOnce = () =>
    harvestObservations({
      workingFolder,
      specName: "0001-add-thing",
      stageName: "implement",
      modelIdentifier: "claude-opus-5-5",
      repositoryPath: "/repo",
      attributeWritersByCheckpointCommits: false,
    });

  writeFileSync(observationsFilePath, "validate timed out\n");
  harvestOnce();
  appendFileSync(observationsFilePath, "validate timed out\n");
  harvestOnce();
  harvestOnce();

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.equal(loggedLines.length, 2, JSON.stringify(loggedLines));
  assert.notEqual(loggedLines[0].id, loggedLines[1].id);
});

test("in a spec repository the writer comes from history: a checkpoint is its stage, a human edit or an uncommitted line is human", async () => {
  const { harvestObservations } = await import(observationsModulePath);
  const { collectHumanSpecEdits } = await import(specRepositoryModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const { checkoutDirectory, specDirectory } = await checkoutWithSpecRepository();
  const harvestAs = (stageName, modelIdentifier) =>
    harvestObservations({
      workingFolder: specDirectory,
      specName: "0001-add-thing",
      stageName,
      modelIdentifier,
      repositoryPath: checkoutDirectory,
      attributeWritersByCheckpointCommits: true,
    });

  // research wrote and committed its line, then was interrupted before its harvest.
  await appendAsStage("research", checkoutDirectory, specDirectory, "research: no tool to read the run log");
  appendFileSync(join(specDirectory, "observations.md"), "human between stages\n");
  collectHumanSpecEdits(specDirectory);
  await appendAsStage("solution", checkoutDirectory, specDirectory, "solution: archetype names collide");
  appendFileSync(join(specDirectory, "observations.md"), "human mid-stage, not yet committed\n");

  harvestAs("solution", "claude-sonnet-5-5");

  const loggedLines = observationsLogLines(observationsLogPath);
  assert.deepEqual(
    loggedLines.map((loggedLine) => [loggedLine.text, loggedLine.stage, loggedLine.model]),
    [
      ["research: no tool to read the run log", "research", null],
      ["human between stages", "human", null],
      ["solution: archetype names collide", "solution", "claude-sonnet-5-5"],
      ["human mid-stage, not yet committed", "human", null],
    ],
  );
  for (const loggedLine of loggedLines) {
    assert.equal(loggedLine.spec, "0001-add-thing");
    assert.equal(loggedLine.repository, checkoutDirectory);
  }

  collectHumanSpecEdits(specDirectory);
  harvestAs("tdd", "claude-opus-5-5");
  assert.equal(observationsLogLines(observationsLogPath).length, 4, "committing the human line later never re-logs it");
});

test("a log that cannot be written prints a warning and never throws", async (testContext) => {
  const { harvestObservations } = await import(observationsModulePath);
  const blockingFilePath = join(mkdtempSync(join(tmpdir(), "devpipe-observations-blocked-")), "not-a-directory");
  writeFileSync(blockingFilePath, "x\n");
  process.env.DEVPIPE_OBSERVATIONS_LOG = join(blockingFilePath, "observations.jsonl");
  const workingFolder = plainWorkingFolder();
  writeFileSync(join(workingFolder, "observations.md"), "a friction\n");
  const consoleLogMock = testContext.mock.method(console, "log", () => {});

  assert.doesNotThrow(() =>
    harvestObservations({
      workingFolder,
      specName: "0001-add-thing",
      stageName: "plan",
      modelIdentifier: "claude-sonnet-5-5",
      repositoryPath: "/repo",
      attributeWritersByCheckpointCommits: false,
    }),
  );

  const printedLines = consoleLogMock.mock.calls.map((call) => call.arguments.join(" "));
  assert.ok(
    printedLines.some((printedLine) => /^observations: failed to append/.test(printedLine)),
    printedLines.join("\n"),
  );
});

test("the reader folds filed marks over entries: unfiled entries carry no issue-ref, the newest mark wins", async () => {
  const { readObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const entry = (id, text) => ({
    kind: "observation",
    id,
    date: "2026-12-01T10:00:00.000Z",
    spec: null,
    stage: "human",
    model: null,
    repository: "/repo",
    text,
  });
  const filedMark = (id, issueRef) => ({ kind: "filed", id, issueRef, date: "2026-12-02T10:00:00.000Z" });
  writeFileSync(
    observationsLogPath,
    [entry("aaaaaaaaaa", "first"), entry("bbbbbbbbbb", "second"), filedMark("aaaaaaaaaa", "#60"), filedMark("aaaaaaaaaa", "#61")]
      .map((logLine) => JSON.stringify(logLine))
      .join("\n") + "\n",
  );

  const observations = readObservations();

  assert.deepEqual(
    observations.map((observation) => [observation.id, observation.text, observation.filedIssueRef]),
    [
      ["aaaaaaaaaa", "first", "#61"],
      ["bbbbbbbbbb", "second", null],
    ],
  );
});

test("the reader skips a log line that is no object, of another kind, or missing a field, and keeps every other entry", async () => {
  const { readObservations } = await import(observationsModulePath);
  const observationsLogPath = freshObservationsLogPath();
  const entry = {
    kind: "observation",
    id: "aaaaaaaaaa",
    date: "2026-12-01T10:00:00.000Z",
    spec: null,
    stage: "human",
    model: null,
    repository: "/repo",
    text: "kept",
  };
  const { id: droppedId, ...entryWithoutId } = entry;
  writeFileSync(
    observationsLogPath,
    [
      "null",
      "[1]",
      "{ torn",
      JSON.stringify({ kind: "note", id: "cccccccccc", date: entry.date }),
      JSON.stringify(entryWithoutId),
      JSON.stringify({ ...entry, id: "bbbbbbbbbb", text: 7 }),
      JSON.stringify({ kind: "filed", id: droppedId, date: "2026-12-02T10:00:00.000Z" }),
      JSON.stringify(entry),
    ].join("\n") + "\n",
  );

  assert.deepEqual(readObservations(), [{ ...entry, filedIssueRef: null }]);
});

test("observations.md is linted like any working spec document: over the line cap is a finding", async () => {
  const { lintSpecFolder } = await import(specLintModulePath);
  const { specDocumentLineCap } = await import(specFormatModulePath);
  const specDirectory = mkdtempSync(join(tmpdir(), "devpipe-observations-lint-"));
  writeFileSync(join(specDirectory, "requirements.md"), "# r\n");
  const observationLines = Array.from({ length: specDocumentLineCap + 1 }, (_, index) => `friction ${index + 1}`);
  writeFileSync(join(specDirectory, "observations.md"), `${observationLines.join("\n")}\n`);

  const findings = lintSpecFolder(specDirectory);

  assert.ok(
    findings.some(
      (finding) =>
        finding.fileName === "observations.md" && finding.finding === `${specDocumentLineCap + 1} lines, cap is ${specDocumentLineCap}`,
    ),
    JSON.stringify(findings),
  );
});

test("a solution-stage eval checks that a planted friction lands in observations.md and not in solution.md", async () => {
  const { loadEvalDefinitions } = await import(evalsModulePath);
  const evalDefinitions = loadEvalDefinitions(join(repositoryRoot, "evals", "tasks"));

  const observationEvals = evalDefinitions.filter(
    (evalDefinition) =>
      evalDefinition.kind === "stage" &&
      JSON.stringify(evalDefinition.manualStages) === JSON.stringify(["solution"]) &&
      (evalDefinition.checkCommands ?? []).some((checkCommand) => /^grep\b.*observations\.md/.test(checkCommand)) &&
      (evalDefinition.checkCommands ?? []).some((checkCommand) => /^! grep\b.*solution\.md/.test(checkCommand)),
  );
  assert.equal(observationEvals.length, 1, evalDefinitions.map((evalDefinition) => evalDefinition.evalName).join(", "));
  assert.notEqual(observationEvals[0].complexityTier, "trivial", "trivial runs skip the solution stage");
});
