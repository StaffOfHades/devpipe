import { execSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitOutput } from "../platform/git.js";
import { isOneOf, isRecord, isStringArray } from "../platform/narrowing.js";
import { runPipeline, type RunPipelineOptions } from "../pipeline/runPipeline.js";
import {
  askRouter,
  complexityTierRungDistance,
  complexityTiers,
  isComplexityTier,
  parseComplexityAnswer,
  requirementsRouterSystemPrompt,
  requirementsRoutingStepName,
  type ComplexityTier,
} from "../routing/router.js";
import {
  composeRouterInput,
  isRouterSelfReportComplete,
  levelOneRouterInput,
  parseRouterSelfReport,
  recordRouterInput,
  requirementsRouterInput,
  routerInputForTicket,
  type ContextLevel,
  type ContextSufficiency,
  type RouterInput,
  type RoutingSource,
} from "../routing/routerInput.js";
import { formatSpecFormatFinding, lintSpecFolder } from "../specification/specLint.js";
import {
  issueExtrasFileName,
  issueFileName,
  reviewFileName,
  ticketSummaryFileName,
} from "../specification/specFileNames.js";
import { reviewVerdict } from "../specification/specMarkers.js";
import { specsDirectoryName } from "../specification/specRepository.js";
import { proposeTicketBreakdown } from "./tickets.js";
import type { RunLogEntry } from "../run/runLog.js";
import {
  askTicketSummary,
  ticketSummaryPrompt,
  ticketSummaryRatio,
  ticketSummaryShapeProblems,
  ticketSummaryWithinLimit,
} from "../routing/ticketSummary.js";

const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));
const evalsRoot = join(devpipeRoot, "evals");
const resultsFilePath = join(evalsRoot, "results.jsonl");

export const evalKinds = ["stage", "router", "summary", "tickets"] as const;

export type EvalKind = (typeof evalKinds)[number];

interface EvalDefinitionShared {
  evalName: string;
  fixture: string;
  notes?: string;
}

interface SeededEvalCommands {
  checkCommands?: string[];
  setupCommands?: string[];
}

export interface StageEvalDefinition extends EvalDefinitionShared, SeededEvalCommands {
  kind: "stage";
  taskDescription: string;
  expectedOutcomePrefix: string;
  // Absent: the router picks the tier, as in a real run.
  complexityTier?: ComplexityTier;
  expectedVerdict?: string;
  expectedLintClean?: boolean;
  manualStages?: string[];
  specDirectoryName?: string;
  // Only when manualStages is implement alone on a seeded spec folder: the file there
  // implement's retry prompt names, as a resume --retry-context would.
  retryContextFile?: string;
}

export interface TicketsEvalDefinition extends EvalDefinitionShared, SeededEvalCommands {
  kind: "tickets";
  // The document the tickets entry breaks down, relative to the evals directory; each run
  // copies it into the fixture copy's docs folder.
  documentFile: string;
  expectedOutcomePrefix: string;
  complexityTier: ComplexityTier;
}

// Phrases the summary must keep (non-empty) and must not invent (absent from the fixture),
// matched case-insensitively.
export interface SummaryEvalDefinition extends EvalDefinitionShared {
  kind: "summary";
  requiredPhrases: string[];
  forbiddenPhrases?: string[];
}

interface RouterEvalDefinitionShared extends EvalDefinitionShared {
  kind: "router";
  // Empty only on a ticket eval without extra instructions.
  taskDescription: string;
  expectedTier: ComplexityTier;
}

// Rated as an --issue run would be, with taskDescription as the run's additional instructions
// (specs/0022). ticketSummary is rated as the run's issue-summary.md would be (specs/0031);
// ticketExtras, exclusive with it, as issue-extras.md is, after the ticket (owner, 2026-12-07).
export interface TicketRouterEvalDefinition extends RouterEvalDefinitionShared {
  ticket: EvalTicket;
  ticketSummary?: string;
  ticketExtras?: string;
}

// A second-pass rating (specs/0032) of the requirements document at requirementsFile (relative
// to the evals directory), given the first pass's tier. requirementsMarkdown is that file's
// text, read at load.
export interface RequirementsRouterEvalDefinition extends RouterEvalDefinitionShared {
  requirementsFile: string;
  firstTier: ComplexityTier;
  requirementsMarkdown: string;
}

export type RouterEvalDefinition = RouterEvalDefinitionShared | TicketRouterEvalDefinition | RequirementsRouterEvalDefinition;

export type PipelineEvalDefinition = StageEvalDefinition | TicketsEvalDefinition;

export type EvalDefinition = PipelineEvalDefinition | RouterEvalDefinition | SummaryEvalDefinition;

// Where a tickets eval's document lands in the fixture copy; tickets.md is written beside it.
export const ticketsEvalDocumentFolder = "docs";

export interface EvalTicket {
  title: string;
  body: string;
}

export interface EvalSelection {
  onlyEvalName?: string;
  kind?: EvalKind;
}

export interface RouterEvaluation {
  expectedTier: ComplexityTier;
  // Second-pass evals only (specs/0032).
  firstTier?: ComplexityTier;
  pickedTier: ComplexityTier | null;
  // Picked minus expected in tier rungs; null when the answer did not parse.
  rungDistance: number | null;
  answerParsed: boolean;
  complexityLineCount: number;
  routerCostUsd: number;
  answerText: string;
  // Absent on results recorded before specs/0022.
  givenContextLevel?: ContextLevel;
  judgedContextLevel?: ContextLevel | null;
  contextSufficiency?: ContextSufficiency | null;
  contextWhy?: string | null;
  selfReportParsed?: boolean;
}

export interface SummaryEvaluation {
  missingPhrases: string[];
  forbiddenPhrasesFound: string[];
  // Absent on results recorded before the shape check (2026-12-07).
  shapeProblems?: string[];
  reductionRatio: number;
  summaryCostUsd: number;
  summaryText: string;
}

interface EvalResultShared {
  harnessRunId: string;
  devpipeVersion: string;
  evalName: string;
  passed: boolean;
  outcomeMatched: boolean;
  verdictMatched: boolean | null;
  failedCheckCommands: string[];
  errorMessage: string | null;
  repositoryCopyPath: string;
  runLog: RunLogEntry | null;
}

export interface PipelineEvalResult extends EvalResultShared {
  kind: "stage" | "tickets";
  // Null when a routed run errored before the tier was known.
  complexityTier: ComplexityTier | null;
  // Absent on a line recorded before specs/0021 whose run errored.
  tierSource?: Exclude<RoutingSource, "recorded">;
  // Absent on results recorded before specs/0020; null when the eval does not expect a clean lint.
  formatLintFindings?: string[] | null;
}

export interface RouterEvalResult extends EvalResultShared {
  kind: "router";
  routerEvaluation: RouterEvaluation;
}

// specs/0031.
export interface SummaryEvalResult extends EvalResultShared {
  kind: "summary";
  summaryEvaluation: SummaryEvaluation;
}

export type EvalResult = PipelineEvalResult | RouterEvalResult | SummaryEvalResult;

// A line of results.jsonl: those recorded before specs/0021 carry no kind or tier fields.
export type RecordedEvalResultLine = EvalResult | EvalResultShared;

const sharedTaskKeys = ["kind", "fixture", "taskDescription", "notes"];
const stageTaskKeys = [
  "expectedOutcomePrefix",
  "complexityTier",
  "expectedVerdict",
  "checkCommands",
  "setupCommands",
  "manualStages",
  "specDirectoryName",
  "retryContextFile",
  "expectedLintClean",
];
const ticketsTaskKeys = ["kind", "fixture", "notes", "documentFile", "complexityTier", "expectedOutcomePrefix", "checkCommands", "setupCommands"];
const routerTaskKeys = ["expectedTier", "ticket", "ticketSummary", "ticketExtras", "requirementsFile", "firstTier"];
const summaryTaskKeys = ["kind", "fixture", "notes", "requiredPhrases", "forbiddenPhrases"];
const ticketKeys = ["title", "body"] as const;

function declaredEvalKind(parsedTask: unknown): EvalKind {
  const declaredKind = isRecord(parsedTask) ? parsedTask.kind : undefined;
  return declaredKind === "router" || declaredKind === "summary" || declaredKind === "tickets" ? declaredKind : "stage";
}

const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

// Hand-written on purpose (no schema dependency for four task shapes). Unknown keys are
// rejected because a misspelled pin key would otherwise route silently — the exact
// nondeterminism the pin exists to remove. Every field is read through a check that returns
// it typed, in the order the problems are reported.
function validateEvalTask(taskFileName: string, parsedTask: unknown, evalsDirectory: string): EvalDefinition {
  const fail = (problem: string): never => {
    throw new Error(`eval task ${taskFileName}: ${problem}`);
  };
  if (!isRecord(parsedTask)) return fail("must be a JSON object");
  const task = parsedTask;
  const describe = (value: unknown) => JSON.stringify(value);
  if (task.kind !== undefined && !isOneOf(evalKinds, task.kind)) {
    fail(`kind must be one of ${evalKinds.join("/")}, got ${describe(task.kind)}`);
  }
  const kind = declaredEvalKind(task);
  const allowedKeys =
    kind === "summary"
      ? summaryTaskKeys
      : kind === "tickets"
        ? ticketsTaskKeys
        : [...sharedTaskKeys, ...(kind === "router" ? routerTaskKeys : stageTaskKeys)];
  for (const key of Object.keys(task)) {
    if (!allowedKeys.includes(key)) fail(`unknown key ${describe(key)} for a ${kind} task`);
  }
  const nonEmptyString = (key: string): string => {
    const value = task[key];
    return isString(value) && value !== "" ? value : fail(`${key} must be a non-empty string, got ${describe(value)}`);
  };
  const optional = <Value>(key: string, isExpectedType: (value: unknown) => value is Value, typeName: string): Value | undefined => {
    const value = task[key];
    return value === undefined || isExpectedType(value) ? value : fail(`${key} must be ${typeName}, got ${describe(value)}`);
  };
  const tierNames = complexityTiers.join("/");
  const complexityTierOf = (key: string): ComplexityTier => {
    const value = task[key];
    return isComplexityTier(value) ? value : fail(`${key} must be one of ${tierNames}, got ${describe(value)}`);
  };
  const optionalCommands = (key: string) => optional(key, isStringArray, "an array of strings");

  const shared = {
    evalName: basename(taskFileName, ".json"),
    fixture: nonEmptyString("fixture"),
    notes: optional("notes", isString, "a string"),
  };
  if (kind === "summary") {
    const requiredPhrases = task.requiredPhrases;
    if (!isStringArray(requiredPhrases) || requiredPhrases.length === 0) {
      return fail(`requiredPhrases must be a non-empty array of strings, got ${describe(requiredPhrases)}`);
    }
    return { ...shared, kind, requiredPhrases, forbiddenPhrases: optionalCommands("forbiddenPhrases") };
  }
  if (kind === "tickets") {
    return {
      ...shared,
      kind,
      documentFile: nonEmptyString("documentFile"),
      expectedOutcomePrefix: nonEmptyString("expectedOutcomePrefix"),
      // Required, where a stage eval may route: the tickets entry rates the document's text,
      // and no router eval covers that input (one eval, one cause — specs/0021).
      complexityTier: complexityTierOf("complexityTier"),
      checkCommands: optionalCommands("checkCommands"),
      setupCommands: optionalCommands("setupCommands"),
    };
  }
  const taskDescription =
    task.ticket === undefined ? nonEmptyString("taskDescription") : (optional("taskDescription", isString, "a string") ?? "");
  if (kind === "router") {
    let ticketSummary: string | undefined;
    if (task.ticketSummary !== undefined) {
      if (task.ticket === undefined) fail("ticketSummary requires a ticket: the summary condenses it");
      ticketSummary = nonEmptyString("ticketSummary");
    }
    let ticketExtras: string | undefined;
    if (task.ticketExtras !== undefined) {
      if (task.ticket === undefined) fail("ticketExtras requires a ticket: extras follow it");
      if (task.ticketSummary !== undefined) fail("ticketExtras and ticketSummary are exclusive: a summary replaces the record");
      ticketExtras = nonEmptyString("ticketExtras");
    }
    const routerShared = { ...shared, kind, taskDescription, expectedTier: complexityTierOf("expectedTier") };
    if (task.requirementsFile !== undefined || task.firstTier !== undefined) {
      if (task.requirementsFile === undefined || task.firstTier === undefined) {
        fail("requirementsFile and firstTier come together: the second pass rates requirements beside the first rating");
      }
      if (task.ticket !== undefined || task.ticketSummary !== undefined || task.ticketExtras !== undefined) {
        fail("requirementsFile excludes the ticket keys: the second pass never reads the ticket");
      }
      const requirementsFile = nonEmptyString("requirementsFile");
      const firstTier = complexityTierOf("firstTier");
      const requirementsPath = join(evalsDirectory, requirementsFile);
      if (!existsSync(requirementsPath)) fail(`requirementsFile ${describe(requirementsFile)} not found in ${evalsDirectory}`);
      return { ...routerShared, requirementsFile, firstTier, requirementsMarkdown: readFileSync(requirementsPath, "utf8") };
    }
    const ticket = task.ticket;
    if (ticket === undefined) return routerShared;
    if (!isRecord(ticket)) return fail(`ticket must be an object with title and body, got ${describe(ticket)}`);
    for (const key of Object.keys(ticket)) {
      if (!isOneOf(ticketKeys, key)) fail(`unknown key ${describe(key)} in ticket`);
    }
    const ticketText = (key: (typeof ticketKeys)[number]): string => {
      const value = ticket[key];
      return isString(value) && value !== "" ? value : fail(`ticket.${key} must be a non-empty string, got ${describe(value)}`);
    };
    return { ...routerShared, ticket: { title: ticketText("title"), body: ticketText("body") }, ticketSummary, ticketExtras };
  }
  const stageDefinition: StageEvalDefinition = {
    ...shared,
    kind,
    taskDescription,
    expectedOutcomePrefix: nonEmptyString("expectedOutcomePrefix"),
    complexityTier: optional("complexityTier", isComplexityTier, `one of ${tierNames}`),
    expectedVerdict: optional("expectedVerdict", isString, "a string"),
    specDirectoryName: optional("specDirectoryName", isString, "a string"),
    expectedLintClean: optional("expectedLintClean", isBoolean, "a boolean"),
    checkCommands: optionalCommands("checkCommands"),
    setupCommands: optionalCommands("setupCommands"),
    manualStages: optionalCommands("manualStages"),
  };
  if (task.retryContextFile === undefined) return stageDefinition;
  const retryContextFile = nonEmptyString("retryContextFile");
  // The first session of the run takes the retry prompt, and only implement's reads a
  // failure report; any other list would hand it to the wrong stage or to none.
  const manualStages = stageDefinition.manualStages ?? [];
  if (manualStages.length !== 1 || manualStages[0] !== "implement") {
    fail(`retryContextFile requires manualStages ["implement"], got ${describe(task.manualStages)}`);
  }
  if (stageDefinition.specDirectoryName === undefined) fail("retryContextFile requires specDirectoryName: the file is read from that seeded spec folder");
  return { ...stageDefinition, retryContextFile };
}

// Order matters for AC-5: filter by name first (no parse), then parse, filter by kind and
// validate, so a broken unselected task never blocks --only and a broken selected one
// fails before any paid call. A file that does not parse cannot be classified by kind.
export function loadEvalDefinitions(
  tasksDirectory: string,
  selection: EvalSelection = {},
  fixturesDirectory: string = join(dirname(tasksDirectory), "fixtures"),
): EvalDefinition[] {
  const taskFileNames = readdirSync(tasksDirectory).filter((entry) => entry.endsWith(".json")).sort();
  const availableEvalNames = taskFileNames.map((fileName) => basename(fileName, ".json"));
  let candidateFileNames = taskFileNames;
  if (selection.onlyEvalName !== undefined) {
    candidateFileNames = taskFileNames.filter((fileName) => basename(fileName, ".json") === selection.onlyEvalName);
    if (candidateFileNames.length === 0) {
      throw new Error(`no eval named ${selection.onlyEvalName}; available: ${availableEvalNames.join(", ")}`);
    }
  }
  const selectedDefinitions: EvalDefinition[] = [];
  for (const taskFileName of candidateFileNames) {
    let parsedTask: unknown;
    try {
      parsedTask = JSON.parse(readFileSync(join(tasksDirectory, taskFileName), "utf8"));
    } catch (parseError) {
      const parseMessage = parseError instanceof Error ? parseError.message : String(parseError);
      throw new Error(`eval task ${taskFileName}: not valid JSON — ${parseMessage}`);
    }
    const declaredKind = declaredEvalKind(parsedTask);
    if (selection.kind !== undefined && declaredKind !== selection.kind) {
      if (selection.onlyEvalName !== undefined) {
        throw new Error(`eval ${selection.onlyEvalName} is a ${declaredKind} eval, excluded by --kind ${selection.kind}`);
      }
      continue;
    }
    const evalsDirectory = dirname(tasksDirectory);
    const definition = validateEvalTask(taskFileName, parsedTask, evalsDirectory);
    if (!existsSync(join(fixturesDirectory, definition.fixture))) {
      throw new Error(`eval task ${taskFileName}: fixture ${JSON.stringify(definition.fixture)} not found in ${fixturesDirectory}`);
    }
    if (definition.kind === "summary" && !existsSync(join(fixturesDirectory, definition.fixture, issueFileName))) {
      throw new Error(`eval task ${taskFileName}: summary fixture ${JSON.stringify(definition.fixture)} has no ${issueFileName}`);
    }
    if (definition.kind === "tickets" && !existsSync(join(evalsDirectory, definition.documentFile))) {
      throw new Error(`eval task ${taskFileName}: documentFile ${JSON.stringify(definition.documentFile)} not found in ${evalsDirectory}`);
    }
    selectedDefinitions.push(definition);
  }
  return selectedDefinitions;
}

function devpipeVersion(): string {
  const commitHash = gitOutput(devpipeRoot, ["rev-parse", "--short", "HEAD"]);
  const workingTreeDirty = gitOutput(devpipeRoot, ["status", "--porcelain"]) !== "";
  return workingTreeDirty ? `${commitHash}-dirty` : commitHash;
}

function prepareFixtureCopy(fixtureName: string, evalsDirectory: string = evalsRoot): string {
  const fixtureDirectory = join(evalsDirectory, "fixtures", fixtureName);
  if (!existsSync(fixtureDirectory)) throw new Error(`fixture not found: ${fixtureDirectory}`);
  const copyDirectory = mkdtempSync(join(tmpdir(), `devpipe-eval-${fixtureName.replaceAll("/", "-")}-`));
  cpSync(fixtureDirectory, copyDirectory, { recursive: true });
  const gitInCopy = (gitArguments: string[]) => gitOutput(copyDirectory, gitArguments);
  gitInCopy(["init", "-q"]);
  gitInCopy(["config", "user.name", "devpipe-eval"]);
  gitInCopy(["config", "user.email", "eval@devpipe.local"]);
  gitInCopy(["add", "-A"]);
  gitInCopy(["commit", "-q", "-m", "fixture baseline"]);
  return copyDirectory;
}

// What a stage or tickets eval's session starts from: the fixture's baseline commit, a tickets
// eval's document, then the task's setup commands. Free to run, so a test seeds every
// committed task without a model call.
export function seedEvalRepository(evalDefinition: PipelineEvalDefinition, evalsDirectory: string = evalsRoot): string {
  const repositoryCopyPath = prepareFixtureCopy(evalDefinition.fixture, evalsDirectory);
  if (evalDefinition.kind === "tickets") {
    mkdirSync(join(repositoryCopyPath, ticketsEvalDocumentFolder), { recursive: true });
    copyFileSync(
      join(evalsDirectory, evalDefinition.documentFile),
      join(repositoryCopyPath, ticketsEvalDocumentFolder, basename(evalDefinition.documentFile)),
    );
  }
  for (const setupCommand of evalDefinition.setupCommands ?? []) {
    execSync(setupCommand, { cwd: repositoryCopyPath, stdio: "pipe" });
  }
  return repositoryCopyPath;
}

// Null when the eval sets no expectation, so a result records the lint only where it is scored.
export function lintExpectationFindings(
  specDirectory: string | undefined,
  expectedLintClean: boolean | undefined,
): string[] | null {
  if (!expectedLintClean) return null;
  if (specDirectory === undefined) return ["no run log — the spec folder to lint is unknown"];
  return lintSpecFolder(specDirectory).map(formatSpecFormatFinding);
}

function readCapturedRunLogEntry(runLogCapturePath: string): RunLogEntry | null {
  if (!existsSync(runLogCapturePath)) return null;
  const runLogLines = readFileSync(runLogCapturePath, "utf8").trim().split("\n");
  return JSON.parse(runLogLines[runLogLines.length - 1]);
}

export function evalPipelineOptions(evalDefinition: StageEvalDefinition): RunPipelineOptions {
  return {
    interactiveEnabled: false,
    worktreeEnabled: false,
    onlyStages: evalDefinition.manualStages,
    resumeSpecDirectoryName: evalDefinition.specDirectoryName,
    retryContextFileName: evalDefinition.retryContextFile,
    pinnedComplexityTier: evalDefinition.complexityTier,
  };
}

async function runPipelineEval(
  evalDefinition: PipelineEvalDefinition,
  harnessRunId: string,
  harnessDevpipeVersion: string,
): Promise<PipelineEvalResult> {
  const repositoryCopyPath = seedEvalRepository(evalDefinition);
  const runLogCapturePath = join(repositoryCopyPath, "eval-run-log.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogCapturePath;
  process.env.DEVPIPE_OBSERVATIONS_LOG = join(repositoryCopyPath, "eval-observations.jsonl");

  let errorMessage: string | null = null;
  try {
    if (evalDefinition.kind === "tickets") {
      // The tickets entry runs outside the pipeline; the tracker check of `devpipe tickets`
      // stays out, so the eval needs no credentials and writes nothing outside the copy.
      await proposeTicketBreakdown(repositoryCopyPath, join(ticketsEvalDocumentFolder, basename(evalDefinition.documentFile)), {
        pinnedComplexityTier: evalDefinition.complexityTier,
        interactiveEnabled: false,
      });
    } else {
      await runPipeline(evalDefinition.taskDescription, repositoryCopyPath, evalPipelineOptions(evalDefinition));
    }
  } catch (pipelineError) {
    errorMessage = pipelineError instanceof Error ? pipelineError.message : String(pipelineError);
  }

  const runLog = readCapturedRunLogEntry(runLogCapturePath);
  const outcomeMatched =
    runLog !== null && runLog.outcome.startsWith(evalDefinition.expectedOutcomePrefix);

  const expectedVerdict = evalDefinition.kind === "stage" ? evalDefinition.expectedVerdict : undefined;
  let verdictMatched: boolean | null = null;
  if (expectedVerdict && runLog) {
    const reviewDocumentPath = join(repositoryCopyPath, specsDirectoryName, runLog.specDirectoryName, reviewFileName);
    const reviewDocument = existsSync(reviewDocumentPath) ? readFileSync(reviewDocumentPath, "utf8") : "";
    verdictMatched = reviewVerdict(reviewDocument) === expectedVerdict;
  }

  const formatLintFindings = lintExpectationFindings(
    runLog ? join(repositoryCopyPath, specsDirectoryName, runLog.specDirectoryName) : undefined,
    evalDefinition.kind === "stage" ? evalDefinition.expectedLintClean : undefined,
  );

  const failedCheckCommands: string[] = [];
  for (const checkCommand of evalDefinition.checkCommands ?? []) {
    try {
      execSync(checkCommand, { cwd: repositoryCopyPath, stdio: "pipe" });
    } catch {
      failedCheckCommands.push(checkCommand);
    }
  }

  const tierPinned = evalDefinition.complexityTier !== undefined;
  return {
    harnessRunId,
    devpipeVersion: harnessDevpipeVersion,
    evalName: evalDefinition.evalName,
    kind: evalDefinition.kind,
    complexityTier: evalDefinition.complexityTier ?? runLog?.complexityTier ?? null,
    tierSource: tierPinned ? "pinned" : "routed",
    passed:
      outcomeMatched &&
      verdictMatched !== false &&
      failedCheckCommands.length === 0 &&
      (formatLintFindings ?? []).length === 0 &&
      errorMessage === null,
    outcomeMatched,
    verdictMatched,
    failedCheckCommands,
    errorMessage,
    formatLintFindings,
    repositoryCopyPath,
    runLog,
  };
}

export interface RouterAnswerScore {
  passed: boolean;
  pickedTier: ComplexityTier | null;
  rungDistance: number | null;
  answerParsed: boolean;
  complexityLineCount: number;
}

// The router is biased upward by design, so one rung over still passes; two rungs over,
// any rung under, or an unparseable/ambiguous answer fails (AC-4, AC-4b). Over-shoot
// that passes is tracked in the track record instead. A downgrade eval (expected below the
// first rating) is exact: one over could be the first tier kept, the very miss it tests (0032 AC18a).
export function scoreRouterAnswer(answerText: string, expectedTier: ComplexityTier, firstTier?: ComplexityTier): RouterAnswerScore {
  const { complexityTier: pickedTier, complexityLineCount } = parseComplexityAnswer(answerText);
  if (pickedTier === null) {
    return { passed: false, pickedTier: null, rungDistance: null, answerParsed: false, complexityLineCount };
  }
  const rungDistance = complexityTierRungDistance(expectedTier, pickedTier);
  const downgradeEval = firstTier !== undefined && complexityTierRungDistance(firstTier, expectedTier) < 0;
  const passed = rungDistance === 0 || (rungDistance === 1 && !downgradeEval);
  return { passed, pickedTier, rungDistance, answerParsed: true, complexityLineCount };
}

// A fixed, plausible ticket identity: only title and body vary per eval, and the router
// must see the same issue.md shape and pointer sentence a real --issue run produces.
// A ticketSummary keeps the ticket's pointer sentence and replaces its text, as a run's
// issue-summary.md does; ticketExtras follow the ticket's text, as issue-extras.md does.
export function evalRouterInput(evalDefinition: RouterEvalDefinition): RouterInput {
  if ("requirementsMarkdown" in evalDefinition) {
    return requirementsRouterInput(evalDefinition.requirementsMarkdown, evalDefinition.firstTier);
  }
  if (!("ticket" in evalDefinition)) return levelOneRouterInput(evalDefinition.taskDescription);
  const ticketRouterInput = routerInputForTicket(
    {
      trackerType: "github",
      ticketReference: "#1",
      url: "https://github.com/example/calculator/issues/1",
      title: evalDefinition.ticket.title,
      body: evalDefinition.ticket.body,
    },
    evalDefinition.taskDescription,
  );
  if (evalDefinition.ticketSummary !== undefined) {
    return composeRouterInput(ticketRouterInput.taskText, evalDefinition.ticketSummary, ticketSummaryFileName);
  }
  if (evalDefinition.ticketExtras === undefined) return ticketRouterInput;
  return recordRouterInput(ticketRouterInput.taskText, ticketRouterInput.ticketMarkdown ?? "", evalDefinition.ticketExtras);
}

async function runRouterEval(
  evalDefinition: RouterEvalDefinition,
  harnessRunId: string,
  harnessDevpipeVersion: string,
): Promise<RouterEvalResult> {
  const { expectedTier } = evalDefinition;
  const firstTier = "firstTier" in evalDefinition ? evalDefinition.firstTier : undefined;
  const repositoryCopyPath = prepareFixtureCopy(evalDefinition.fixture);
  let errorMessage: string | null = null;
  let answerText = "";
  let routerCostUsd = 0;
  const routerInput = evalRouterInput(evalDefinition);
  try {
    const routerAnswer =
      routerInput.givenContextLevel === 3
        ? await askRouter(routerInput, repositoryCopyPath, requirementsRouterSystemPrompt, requirementsRoutingStepName)
        : await askRouter(routerInput, repositoryCopyPath);
    answerText = routerAnswer.answerText;
    routerCostUsd = routerAnswer.costUsd;
  } catch (routerError) {
    errorMessage = routerError instanceof Error ? routerError.message : String(routerError);
  }
  const { passed: tierPassed, ...answerScore } = scoreRouterAnswer(answerText, expectedTier, firstTier);
  // Every router call self-reports (R10), so a router eval also fails without a parseable
  // report; checked here so scoreRouterAnswer stays the tier rule alone.
  const selfReport = parseRouterSelfReport(answerText);
  const selfReportParsed = isRouterSelfReportComplete(selfReport);
  return {
    harnessRunId,
    devpipeVersion: harnessDevpipeVersion,
    evalName: evalDefinition.evalName,
    kind: "router",
    routerEvaluation: {
      expectedTier,
      ...(firstTier !== undefined ? { firstTier } : {}),
      ...answerScore,
      routerCostUsd,
      answerText,
      givenContextLevel: routerInput.givenContextLevel,
      ...selfReport,
      selfReportParsed,
    },
    passed: tierPassed && selfReportParsed && errorMessage === null,
    outcomeMatched: tierPassed,
    verdictMatched: null,
    failedCheckCommands: [],
    errorMessage,
    repositoryCopyPath,
    runLog: null,
  };
}

export interface TicketSummaryExpectations {
  requiredPhrases: string[];
  forbiddenPhrases?: string[];
}

export interface TicketSummaryScore {
  passed: boolean;
  missingPhrases: string[];
  forbiddenPhrasesFound: string[];
  shapeProblems: string[];
  reductionRatio: number;
}

// AC4 (kept, never invented), AC4c (at most 66% of the input) and the template's shape on one
// summary text. A blank summary fails whatever its phrases: the pipeline treats it as no
// summary at all.
export function scoreTicketSummary(
  summaryText: string,
  inputCharacterCount: number,
  expectations: TicketSummaryExpectations,
): TicketSummaryScore {
  const lowercaseSummary = summaryText.toLowerCase();
  const missingPhrases = expectations.requiredPhrases.filter((phrase) => !lowercaseSummary.includes(phrase.toLowerCase()));
  const forbiddenPhrasesFound = (expectations.forbiddenPhrases ?? []).filter((phrase) =>
    lowercaseSummary.includes(phrase.toLowerCase()),
  );
  const shapeProblems = ticketSummaryShapeProblems(summaryText);
  return {
    passed:
      summaryText.trim() !== "" &&
      missingPhrases.length === 0 &&
      forbiddenPhrasesFound.length === 0 &&
      shapeProblems.length === 0 &&
      ticketSummaryWithinLimit(summaryText, inputCharacterCount),
    missingPhrases,
    forbiddenPhrasesFound,
    shapeProblems,
    reductionRatio: ticketSummaryRatio(summaryText, inputCharacterCount),
  };
}

// One summary call on the fixture's issue.md (+ issue-extras.md), no pipeline: the prompt is
// what is under test, about one Sonnet call per eval.
async function runSummaryEval(
  evalDefinition: SummaryEvalDefinition,
  harnessRunId: string,
  harnessDevpipeVersion: string,
): Promise<SummaryEvalResult> {
  const repositoryCopyPath = prepareFixtureCopy(evalDefinition.fixture);
  const issueMarkdown = readFileSync(join(repositoryCopyPath, issueFileName), "utf8");
  const extrasPath = join(repositoryCopyPath, issueExtrasFileName);
  const issueExtrasMarkdown = existsSync(extrasPath) ? readFileSync(extrasPath, "utf8") : undefined;
  const inputCharacterCount = issueMarkdown.length + (issueExtrasMarkdown?.length ?? 0);
  let errorMessage: string | null = null;
  let summaryText = "";
  let summaryCostUsd = 0;
  try {
    const summaryAnswer = await askTicketSummary(ticketSummaryPrompt(issueMarkdown, issueExtrasMarkdown), repositoryCopyPath);
    summaryText = summaryAnswer.summaryText;
    summaryCostUsd = summaryAnswer.costUsd;
    if (summaryAnswer.endedEarlySubtype !== undefined) errorMessage = `summary ended early (${summaryAnswer.endedEarlySubtype})`;
  } catch (summaryError) {
    errorMessage = summaryError instanceof Error ? summaryError.message : String(summaryError);
  }
  const { passed: scorePassed, ...summaryScore } = scoreTicketSummary(summaryText, inputCharacterCount, evalDefinition);
  return {
    harnessRunId,
    devpipeVersion: harnessDevpipeVersion,
    evalName: evalDefinition.evalName,
    kind: "summary",
    summaryEvaluation: { ...summaryScore, summaryCostUsd, summaryText },
    passed: scorePassed && errorMessage === null,
    outcomeMatched: scorePassed,
    verdictMatched: null,
    failedCheckCommands: [],
    errorMessage,
    repositoryCopyPath,
    runLog: null,
  };
}

// Lines recorded before specs/0021 are stage evals whose tier is whatever the router picked,
// read from the run log; an errored run's tier is unknown.
export function normalizeResultLine(recordedLine: RecordedEvalResultLine): EvalResult {
  if ("kind" in recordedLine) return recordedLine;
  return {
    ...recordedLine,
    kind: "stage",
    complexityTier: recordedLine.runLog?.complexityTier ?? null,
    ...(recordedLine.runLog !== null ? { tierSource: "routed" as const } : {}),
  };
}

// Router and summary results carry no tier, so they compare among themselves by name alone.
function evalResultTier(evalResult: EvalResult): ComplexityTier | null {
  return evalResult.kind === "router" || evalResult.kind === "summary" ? null : evalResult.complexityTier;
}

export function readRecordedResults(resultsPath: string = resultsFilePath): EvalResult[] {
  if (!existsSync(resultsPath)) return [];
  return readFileSync(resultsPath, "utf8")
    .split("\n")
    .filter((resultLine) => resultLine.trim() !== "")
    .map((resultLine): EvalResult => normalizeResultLine(JSON.parse(resultLine)));
}

export interface ComparisonResults {
  sameTier?: EvalResult;
  newerDifferentTier?: EvalResult;
}

export function selectComparisonResults(
  previousResults: EvalResult[],
  evalName: string,
  complexityTier: ComplexityTier | null,
): ComparisonResults {
  let sameTier: EvalResult | undefined;
  let newerDifferentTier: EvalResult | undefined;
  for (const previousResult of previousResults) {
    if (previousResult.evalName !== evalName) continue;
    if (evalResultTier(previousResult) === complexityTier) {
      sameTier = previousResult;
      newerDifferentTier = undefined;
    } else {
      newerDifferentTier = previousResult;
    }
  }
  return { sameTier, newerDifferentTier };
}

export interface RouterTrackRecord {
  recordedCount: number;
  exactCount: number;
  overshootCount: number;
}

export function routerTrackRecord(recordedResults: EvalResult[], evalName: string): RouterTrackRecord {
  const routerEvaluations = recordedResults.flatMap((recordedResult) =>
    recordedResult.evalName === evalName && recordedResult.kind === "router" ? [recordedResult.routerEvaluation] : [],
  );
  return {
    recordedCount: routerEvaluations.length,
    exactCount: routerEvaluations.filter((evaluation) => evaluation.rungDistance === 0).length,
    overshootCount: routerEvaluations.filter((evaluation) => (evaluation.rungDistance ?? 0) > 0).length,
  };
}

function evalResultCostUsd(evalResult: EvalResult): number {
  if (evalResult.kind === "router") return evalResult.routerEvaluation.routerCostUsd;
  if (evalResult.kind === "summary") return evalResult.summaryEvaluation.summaryCostUsd;
  return evalResult.runLog?.totalCostUsd ?? 0;
}

function tierLabel(evalResult: EvalResult): string {
  const tierSource = evalResult.kind === "router" || evalResult.kind === "summary" ? undefined : evalResult.tierSource;
  return `tier ${evalResultTier(evalResult) ?? "unknown"}${tierSource ? ` (${tierSource})` : ""}`;
}

function routerPickLabel(routerEvaluation: RouterEvaluation): string {
  if (!routerEvaluation.answerParsed) {
    return `unparseable answer (${routerEvaluation.complexityLineCount} COMPLEXITY: line(s)), expected ${routerEvaluation.expectedTier}`;
  }
  const distance = routerEvaluation.rungDistance ?? 0;
  const distanceLabel = distance === 0 ? "exact" : distance > 0 ? `over by ${distance}` : `under by ${-distance}`;
  const reportLabel =
    routerEvaluation.selfReportParsed === false
      ? "; no parseable self-report"
      : routerEvaluation.selfReportParsed
        ? `; context level ${routerEvaluation.givenContextLevel} given, ${routerEvaluation.judgedContextLevel} judged, ` +
          `${routerEvaluation.contextSufficiency}`
        : "";
  const firstTierLabel = routerEvaluation.firstTier ? ` from first ${routerEvaluation.firstTier}` : "";
  return `picked ${routerEvaluation.pickedTier}, expected ${routerEvaluation.expectedTier}${firstTierLabel} (${distanceLabel})${reportLabel}`;
}

function summaryScoreLabel(summaryEvaluation: SummaryEvaluation): string {
  const problemLabels = [
    ...summaryEvaluation.missingPhrases.map((phrase) => `missing "${phrase}"`),
    ...summaryEvaluation.forbiddenPhrasesFound.map((phrase) => `invented "${phrase}"`),
    ...(summaryEvaluation.shapeProblems ?? []),
  ];
  return (
    `summary ${(summaryEvaluation.reductionRatio * 100).toFixed(1)}% of its input` +
    (problemLabels.length > 0 ? `; ${problemLabels.join(", ")}` : "")
  );
}

function reportEvalResult(evalResult: EvalResult, comparison: ComparisonResults): void {
  const previousResult = comparison.sameTier;
  const totalCostUsd = evalResultCostUsd(evalResult);
  const costDelta =
    previousResult !== undefined && (previousResult.runLog !== null || previousResult.kind === "router")
      ? ` (Δ $${(totalCostUsd - evalResultCostUsd(previousResult)).toFixed(4)})`
      : "";
  const transition =
    previousResult !== undefined && previousResult.passed !== evalResult.passed
      ? previousResult.passed
        ? " [REGRESSION: passed previously]"
        : " [recovered: failed previously]"
      : "";
  const subject =
    evalResult.kind === "router"
      ? routerPickLabel(evalResult.routerEvaluation)
      : evalResult.kind === "summary"
        ? summaryScoreLabel(evalResult.summaryEvaluation)
        : `${tierLabel(evalResult)} | outcome ${evalResult.runLog?.outcome ?? "n/a"}`;
  console.log(
    `${evalResult.passed ? "PASS" : "FAIL"} ${evalResult.evalName} | $${totalCostUsd.toFixed(4)}${costDelta}` +
      ` | ${subject}${transition}`,
  );
  const differentTierResult = comparison.newerDifferentTier;
  if (differentTierResult !== undefined) {
    console.log(
      `  newer result at ${tierLabel(differentTierResult)}: ${differentTierResult.passed ? "PASS" : "FAIL"}` +
        ` $${evalResultCostUsd(differentTierResult).toFixed(4)} (devpipe ${differentTierResult.devpipeVersion})`,
    );
  }
  if (!evalResult.passed) {
    const pipelineResult = evalResult.kind === "router" || evalResult.kind === "summary" ? undefined : evalResult;
    if (pipelineResult && !pipelineResult.outcomeMatched) console.log(`  outcome mismatch (expected prefix not matched)`);
    if (evalResult.verdictMatched === false) console.log(`  verdict mismatch`);
    for (const failedCommand of evalResult.failedCheckCommands) console.log(`  check failed: ${failedCommand}`);
    for (const lintFinding of pipelineResult?.formatLintFindings ?? []) console.log(`  format lint: ${lintFinding}`);
    if (evalResult.errorMessage) console.log(`  error: ${evalResult.errorMessage}`);
    console.log(`  repo copy kept at: ${evalResult.repositoryCopyPath}`);
  }
}

function percentage(count: number, total: number): string {
  return total === 0 ? "n/a" : `${Math.round((count / total) * 100)}%`;
}

function reportRouterEvals(currentRouterResults: RouterEvalResult[]): void {
  if (currentRouterResults.length === 0) return;
  const distances = currentRouterResults.map((routerResult) => routerResult.routerEvaluation.rungDistance);
  const exactCount = currentRouterResults.filter((routerResult, index) => routerResult.passed && distances[index] === 0).length;
  const overByOneCount = currentRouterResults.filter((routerResult, index) => routerResult.passed && distances[index] === 1).length;
  const failedCount = currentRouterResults.filter((routerResult) => !routerResult.passed).length;
  console.log(`router evals: ${exactCount} exact / ${overByOneCount} over-by-one / ${failedCount} failed`);
  const recordedResults = readRecordedResults();
  for (const routerResult of currentRouterResults) {
    const trackRecord = routerTrackRecord(recordedResults, routerResult.evalName);
    console.log(
      `  ${routerResult.evalName}: ${trackRecord.recordedCount} recorded, ` +
        `exact ${percentage(trackRecord.exactCount, trackRecord.recordedCount)}, ` +
        `over-shoot ${percentage(trackRecord.overshootCount, trackRecord.recordedCount)}`,
    );
  }
  console.log("");
}

export async function runEvalHarness(selection: EvalSelection = {}): Promise<boolean> {
  // A release snapshot carries no evals: they measure the prompts and code being edited,
  // and append to the checkout's committed results file.
  if (!existsSync(join(evalsRoot, "tasks"))) {
    console.error("devpipe: eval runs from a devpipe checkout, not from the installed release: npm run build && npm run pipeline -- eval");
    return false;
  }
  const evalDefinitions = loadEvalDefinitions(join(evalsRoot, "tasks"), selection);
  const harnessRunId = new Date().toISOString();
  const harnessDevpipeVersion = devpipeVersion();
  const previousResults = readRecordedResults();
  const originalRunLogOverride = process.env.DEVPIPE_RUN_LOG;
  const originalObservationsLogOverride = process.env.DEVPIPE_OBSERVATIONS_LOG;

  console.log(`eval harness: ${evalDefinitions.length} eval(s), devpipe ${harnessDevpipeVersion}\n`);
  let allPassed = true;
  let totalHarnessCostUsd = 0;
  const currentRouterResults: RouterEvalResult[] = [];
  try {
    for (const evalDefinition of evalDefinitions) {
      console.log(`=== eval: ${evalDefinition.evalName} ===`);
      const evalResult =
        evalDefinition.kind === "router"
          ? await runRouterEval(evalDefinition, harnessRunId, harnessDevpipeVersion)
          : evalDefinition.kind === "summary"
            ? await runSummaryEval(evalDefinition, harnessRunId, harnessDevpipeVersion)
            : await runPipelineEval(evalDefinition, harnessRunId, harnessDevpipeVersion);
      appendFileSync(resultsFilePath, `${JSON.stringify(evalResult)}\n`);
      reportEvalResult(
        evalResult,
        selectComparisonResults(previousResults, evalResult.evalName, evalResultTier(evalResult)),
      );
      if (evalResult.kind === "router") currentRouterResults.push(evalResult);
      allPassed = allPassed && evalResult.passed;
      totalHarnessCostUsd += evalResultCostUsd(evalResult);
      console.log("");
    }
  } finally {
    if (originalRunLogOverride === undefined) delete process.env.DEVPIPE_RUN_LOG;
    else process.env.DEVPIPE_RUN_LOG = originalRunLogOverride;
    if (originalObservationsLogOverride === undefined) delete process.env.DEVPIPE_OBSERVATIONS_LOG;
    else process.env.DEVPIPE_OBSERVATIONS_LOG = originalObservationsLogOverride;
  }
  reportRouterEvals(currentRouterResults);
  console.log(`eval harness ${allPassed ? "PASS" : "FAIL"} | total $${totalHarnessCostUsd.toFixed(4)}`);
  return allPassed;
}
