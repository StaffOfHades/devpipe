import { execFileSync, execSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewVerdict, runPipeline } from "./pipeline.js";
import { formatSpecFormatFinding, lintSpecFolder } from "./specFormat.js";
import type { RunLogEntry } from "./runLog.js";

const devpipeRoot = fileURLToPath(new URL("..", import.meta.url));
const evalsRoot = join(devpipeRoot, "evals");
const resultsFilePath = join(evalsRoot, "results.jsonl");

interface EvalDefinition {
  evalName: string;
  fixture: string;
  taskDescription: string;
  expectedOutcomePrefix: string;
  expectedVerdict?: string;
  checkCommands?: string[];
  setupCommands?: string[];
  manualStages?: string[];
  specDirectoryName?: string;
  expectedLintClean?: boolean;
}

interface EvalResult {
  harnessRunId: string;
  devpipeVersion: string;
  evalName: string;
  passed: boolean;
  outcomeMatched: boolean;
  verdictMatched: boolean | null;
  failedCheckCommands: string[];
  errorMessage: string | null;
  // Absent on results recorded before specs/0020; null when the eval does not expect a clean lint.
  formatLintFindings?: string[] | null;
  repositoryCopyPath: string;
  runLog: RunLogEntry | null;
}

function loadEvalDefinitions(onlyEvalName?: string): EvalDefinition[] {
  const tasksRoot = join(evalsRoot, "tasks");
  const definitions = readdirSync(tasksRoot)
    .filter((entry) => entry.endsWith(".json"))
    .map((entry) => ({
      evalName: basename(entry, ".json"),
      ...JSON.parse(readFileSync(join(tasksRoot, entry), "utf8")),
    }));
  if (!onlyEvalName) return definitions;
  const selected = definitions.filter((definition) => definition.evalName === onlyEvalName);
  if (selected.length === 0) {
    throw new Error(`no eval named ${onlyEvalName}; available: ${definitions.map((d) => d.evalName).join(", ")}`);
  }
  return selected;
}

function devpipeVersion(): string {
  const commitHash = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: devpipeRoot, stdio: "pipe" })
    .toString()
    .trim();
  const workingTreeDirty =
    execFileSync("git", ["status", "--porcelain"], { cwd: devpipeRoot, stdio: "pipe" }).toString().trim() !== "";
  return workingTreeDirty ? `${commitHash}-dirty` : commitHash;
}

function prepareFixtureCopy(fixtureName: string): string {
  const fixtureDirectory = join(evalsRoot, "fixtures", fixtureName);
  if (!existsSync(fixtureDirectory)) throw new Error(`fixture not found: ${fixtureDirectory}`);
  const copyDirectory = mkdtempSync(join(tmpdir(), `devpipe-eval-${fixtureName}-`));
  cpSync(fixtureDirectory, copyDirectory, { recursive: true });
  const gitInCopy = (gitArguments: string[]) =>
    execFileSync("git", gitArguments, { cwd: copyDirectory, stdio: "pipe" });
  gitInCopy(["init", "-q"]);
  gitInCopy(["config", "user.name", "devpipe-eval"]);
  gitInCopy(["config", "user.email", "eval@devpipe.local"]);
  gitInCopy(["add", "-A"]);
  gitInCopy(["commit", "-q", "-m", "fixture baseline"]);
  return copyDirectory;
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

async function runSingleEval(
  evalDefinition: EvalDefinition,
  harnessRunId: string,
  harnessDevpipeVersion: string,
): Promise<EvalResult> {
  const repositoryCopyPath = prepareFixtureCopy(evalDefinition.fixture);
  for (const setupCommand of evalDefinition.setupCommands ?? []) {
    execSync(setupCommand, { cwd: repositoryCopyPath, stdio: "pipe" });
  }
  const runLogCapturePath = join(repositoryCopyPath, "eval-run-log.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogCapturePath;

  let errorMessage: string | null = null;
  try {
    await runPipeline(evalDefinition.taskDescription, repositoryCopyPath, {
      interactiveEnabled: false,
      worktreeEnabled: false,
      onlyStages: evalDefinition.manualStages,
      resumeSpecDirectoryName: evalDefinition.specDirectoryName,
    });
  } catch (pipelineError) {
    errorMessage = pipelineError instanceof Error ? pipelineError.message : String(pipelineError);
  }

  const runLog = readCapturedRunLogEntry(runLogCapturePath);
  const outcomeMatched = runLog !== null && runLog.outcome.startsWith(evalDefinition.expectedOutcomePrefix);

  let verdictMatched: boolean | null = null;
  if (evalDefinition.expectedVerdict && runLog) {
    const reviewDocumentPath = join(repositoryCopyPath, "specs", runLog.specDirectoryName, "review.md");
    const reviewDocument = existsSync(reviewDocumentPath) ? readFileSync(reviewDocumentPath, "utf8") : "";
    verdictMatched = reviewVerdict(reviewDocument) === evalDefinition.expectedVerdict;
  }

  const formatLintFindings = lintExpectationFindings(
    runLog ? join(repositoryCopyPath, "specs", runLog.specDirectoryName) : undefined,
    evalDefinition.expectedLintClean,
  );

  const failedCheckCommands: string[] = [];
  for (const checkCommand of evalDefinition.checkCommands ?? []) {
    try {
      execSync(checkCommand, { cwd: repositoryCopyPath, stdio: "pipe" });
    } catch {
      failedCheckCommands.push(checkCommand);
    }
  }

  return {
    harnessRunId,
    devpipeVersion: harnessDevpipeVersion,
    evalName: evalDefinition.evalName,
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

function previousResultsByEvalName(currentHarnessRunId: string): Map<string, EvalResult> {
  const previousResults = new Map<string, EvalResult>();
  if (!existsSync(resultsFilePath)) return previousResults;
  for (const resultLine of readFileSync(resultsFilePath, "utf8").trim().split("\n")) {
    if (resultLine === "") continue;
    const parsedResult = JSON.parse(resultLine) as EvalResult;
    if (parsedResult.harnessRunId !== currentHarnessRunId) previousResults.set(parsedResult.evalName, parsedResult);
  }
  return previousResults;
}

function reportEvalResult(evalResult: EvalResult, previousResult: EvalResult | undefined): void {
  const totalCostUsd = evalResult.runLog?.totalCostUsd ?? 0;
  const costDelta =
    previousResult?.runLog != null ? ` (Δ $${(totalCostUsd - previousResult.runLog.totalCostUsd).toFixed(4)})` : "";
  const transition =
    previousResult !== undefined && previousResult.passed !== evalResult.passed
      ? previousResult.passed
        ? " [REGRESSION: passed previously]"
        : " [recovered: failed previously]"
      : "";
  console.log(
    `${evalResult.passed ? "PASS" : "FAIL"} ${evalResult.evalName} | $${totalCostUsd.toFixed(4)}${costDelta}` +
      ` | outcome ${evalResult.runLog?.outcome ?? "n/a"}${transition}`,
  );
  if (!evalResult.passed) {
    if (!evalResult.outcomeMatched) console.log(`  outcome mismatch (expected prefix not matched)`);
    if (evalResult.verdictMatched === false) console.log(`  verdict mismatch`);
    for (const failedCommand of evalResult.failedCheckCommands) console.log(`  check failed: ${failedCommand}`);
    for (const lintFinding of evalResult.formatLintFindings ?? []) console.log(`  format lint: ${lintFinding}`);
    if (evalResult.errorMessage) console.log(`  error: ${evalResult.errorMessage}`);
    console.log(`  repo copy kept at: ${evalResult.repositoryCopyPath}`);
  }
}

export async function runEvalHarness(onlyEvalName?: string): Promise<boolean> {
  const evalDefinitions = loadEvalDefinitions(onlyEvalName);
  const harnessRunId = new Date().toISOString();
  const harnessDevpipeVersion = devpipeVersion();
  const previousResults = previousResultsByEvalName(harnessRunId);
  const originalRunLogOverride = process.env.DEVPIPE_RUN_LOG;

  console.log(`eval harness: ${evalDefinitions.length} eval(s), devpipe ${harnessDevpipeVersion}\n`);
  let allPassed = true;
  let totalHarnessCostUsd = 0;
  try {
    for (const evalDefinition of evalDefinitions) {
      console.log(`=== eval: ${evalDefinition.evalName} ===`);
      const evalResult = await runSingleEval(evalDefinition, harnessRunId, harnessDevpipeVersion);
      appendFileSync(resultsFilePath, `${JSON.stringify(evalResult)}\n`);
      reportEvalResult(evalResult, previousResults.get(evalDefinition.evalName));
      allPassed = allPassed && evalResult.passed;
      totalHarnessCostUsd += evalResult.runLog?.totalCostUsd ?? 0;
      console.log("");
    }
  } finally {
    if (originalRunLogOverride === undefined) delete process.env.DEVPIPE_RUN_LOG;
    else process.env.DEVPIPE_RUN_LOG = originalRunLogOverride;
  }
  console.log(`eval harness ${allPassed ? "PASS" : "FAIL"} | total $${totalHarnessCostUsd.toFixed(4)}`);
  return allPassed;
}
