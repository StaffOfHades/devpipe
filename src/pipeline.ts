import { query } from "@anthropic-ai/claude-agent-sdk";
import { execFileSync, execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { pipelineStages, stageToolSet, type PipelineStageDefinition, type StageName, type TddPromptContext } from "./stages.js";
import {
  confirmTddTestsRed,
  existingTestFilesChangedByTdd,
  detectTestFrameworks,
  readTddRecord,
  tddFilesChangedSinceUnmark,
  tddValidationFailures,
  type SuiteResult,
} from "./tdd.js";
import { buildStageHooks, checkpointCommitSubject } from "./hooks.js";
import { installStageSkillsAnnounced } from "./stageSkills.js";
import {
  formatStageBanner,
  formatStageDone,
  formatReviewMapReport,
  formatStageLintReport,
  paint,
  StageProgress,
  type StagePosition,
} from "./terminal.js";
import { claudeExecutableOptions, UsageLimitReachedError, UsageLimitWatcher } from "./claudeCli.js";
import {
  classifyRequirementsComplexity,
  classifyTaskComplexity,
  complexityTierRungDistance,
  isComplexityTier,
  modelForStageAtTier,
  requirementsRoutingStepName,
  resolveRetryStep,
  parseComplexityTier,
  routerModelIdentifier,
  stageEffortLevel,
  type ComplexityTier,
} from "./router.js";
import { runInteractiveStage } from "./interactive.js";
import { harvestObservations } from "./observations.js";
import type { Forge } from "./forge.js";
import { publishMergeRequest, publishOutcomeMarkdown } from "./publish.js";
import { finalizeKnowledgeBundle } from "./knowledgeBundle.js";
import {
  archiveSpecFolder,
  canonicalPath,
  collectHumanSpecEdits,
  commitAllRepositoryChanges,
  repositoryHeadSha,
  retirePreviousReview,
  setAsideStageLeftovers,
  uncommittedRepositoryEntries,
  ensureSpecRepository,
  humanEditNotice,
  specFileEditedSinceCodeWrote,
  migrateLegacySpecLayout,
  specDirectoryPath,
  specsDirectoryName,
  writeSpecFile,
} from "./specRepository.js";
import {
  appendRunLogEntry,
  runLogRatedRouting,
  runLogStageEntries,
  stageTokenUsageFromResult,
  type RunLogEntry,
  type RunLogTicketContext,
  type StageTokenUsage,
} from "./runLog.js";
import {
  installRunInterruptListeners,
  interruptedRunOutcome,
  interruptExitCode,
  interruptSignalOfChildError,
  letPendingSignalArrive,
  rethrowRunInterruption,
  RunInterruptedError,
} from "./runInterruption.js";
import {
  approvedRouteTierRecordText,
  complexityRecordSettlesRouting,
  complexityRecordText,
  heldSecondRatingTier,
  recordedFirstRatingTier,
  requirementsRouterInput,
  routerInputForRun,
  twoRatingRecordText,
  type RouterInput,
  type RoutingDecision,
} from "./routerInput.js";
import {
  baseCommitFileName,
  changedSpecDocuments,
  complexityFileName,
  extractMarkerLines,
  extractUnresolvedMarkerLines,
  formatUnresolvedMarkerLines,
  implementationNotesFileName,
  issueExtrasFileName,
  issueFileName,
  lintSpecFolder,
  mergeRequestFileName,
  publishRecordFileName,
  requirementsFileName,
  researchFileName,
  reviewFileName,
  reviewMapFindings,
  reviewMapHaltCondition,
  reviewVerdict,
  snapshotSpecDocuments,
  solutionFileName,
  specFormatStampLines,
  taskFileName,
  tddPlanFileName,
  ticketSummaryFileName,
  validationFileName,
  webResearchFileName,
  type ReviewVerdict,
  type SpecDocumentSnapshot,
} from "./specFormat.js";
export { extractMarkerLines, extractUnresolvedMarkerLines, reviewVerdict } from "./specFormat.js";
import {
  publishMergeRequestTicketNote,
  readTrackerConfig,
  type RunCollaborators,
  type TicketContextRecord,
} from "./tracker.js";
import {
  askTicketSummary as askTicketSummaryModel,
  ticketSummaryModelIdentifier,
  ticketSummaryPrompt,
  ticketSummaryPercentLimit,
  ticketSummaryRatio,
  ticketSummaryStepName,
  ticketSummaryWithinLimit,
} from "./ticketSummary.js";
import {
  ensureRunWorktree,
  archiveRootForRepository,
  archivedRunNumbers,
  existingRunBranchNumbers,
  devpipeConfigFileName,
  devpipeHomeDirectory,
  runBranchName,
  runWorktreeSetupCommands,
} from "./worktree.js";

export interface StageRunResult {
  stageName: string;
  modelIdentifier: string;
  interactive: boolean;
  costUsd: number;
  durationMs: number;
  numTurns: number;
  resultText: string;
  endedEarlySubtype?: string;
  tokenUsage?: StageTokenUsage;
}

export type PipelineNodeName = Exclude<StageName, "tickets"> | "validate";

export const pipelineNodeNames: PipelineNodeName[] = [
  "plan",
  "research",
  "solution",
  "tdd",
  "implement",
  "validate",
  "review",
  "merge-request",
];

export const maximumValidationRetries = 2;
export const maximumReviewIterations = 2;

// The task is part of the run's memory like every other input: recorded once, read back on
// resume. Resume commands therefore carry no task text — pasted back into a shell, a task
// holding quotes, backticks or `$` broke the command or ran as one. The file wins over
// command-line text, so editing it is how a task is corrected mid-run.
export function resolveTaskDescription(requestedTaskDescription: string, specDirectory: string): string {
  const recordedTaskDescription = readSpecArtifact(specDirectory, taskFileName).trim();
  if (recordedTaskDescription !== "") {
    if (requestedTaskDescription !== "" && requestedTaskDescription.trim() !== recordedTaskDescription) {
      console.log(`task: using ${join(specDirectory, taskFileName)} — the command-line text differs and is ignored`);
    }
    return recordedTaskDescription;
  }
  if (requestedTaskDescription === "") {
    throw new Error(`no task recorded in ${join(specDirectory, taskFileName)} — pass the task description on the command line`);
  }
  writeSpecFile(specDirectory, taskFileName, `${requestedTaskDescription}\n`);
  return requestedTaskDescription;
}

function recordedBaseCommitSha(specDirectory: string): string | undefined {
  return parseBaseCommitSha(readSpecArtifact(specDirectory, baseCommitFileName));
}

export function parseBaseCommitSha(documentText: string): string | undefined {
  const shaCandidate = extractMarkerLines(documentText, "BASE-COMMIT:")[0]?.replace(/^\s*BASE-COMMIT:\s*/, "").trim();
  return shaCandidate && /^[0-9a-f]{7,40}$/i.test(shaCandidate) ? shaCandidate : undefined;
}

// The run's base is a commit recorded in the spec folder, not a repository tag: tags
// are shared by every worktree of a repository, so a tag would be clobbered by the next
// concurrent run and the reviewer would diff against a stranger's start.
function recordBaseCommit(specDirectory: string, executionDirectory: string): void {
  const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: executionDirectory }).toString().trim();
  writeSpecFile(specDirectory, baseCommitFileName, `BASE-COMMIT: ${headSha}\n${specFormatStampLines()}`);
}

// Runs started before base-commit.md existed carry a pipeline-start tag; adopt it once.
export function readBaseCommitSha(specDirectory: string, executionDirectory: string): string {
  const recordedSha = parseBaseCommitSha(readSpecArtifact(specDirectory, baseCommitFileName));
  if (recordedSha) return recordedSha;
  try {
    const legacyTagSha = execFileSync("git", ["rev-parse", "pipeline-start^{commit}"], {
      cwd: executionDirectory,
      stdio: "pipe",
    })
      .toString()
      .trim();
    writeSpecFile(specDirectory, baseCommitFileName, `BASE-COMMIT: ${legacyTagSha}\n${specFormatStampLines()}`);
    return legacyTagSha;
  } catch {
    throw new Error(
      `base commit unknown: write ${join(specDirectory, baseCommitFileName)} with ` +
        `'BASE-COMMIT: <sha>' (the commit the run started from)`,
    );
  }
}

// tdd's record is bounded by the run's base; a spec folder seeded before base-commit.md
// existed adopts the legacy tag like review does, and with neither there is no tdd record.
function tddBaseCommitSha(specDirectory: string, executionDirectory: string): string | undefined {
  try {
    return readBaseCommitSha(specDirectory, executionDirectory);
  } catch {
    return undefined;
  }
}

// Only a run whose spec folder holds plan.md hands implement and review anything about tdd,
// so an older or trivial run's prompts stay as they were (AC5).
function tddPromptContextFor(stageName: string, specDirectory: string, executionDirectory: string): TddPromptContext | undefined {
  if (stageName === "tdd") return { detectedTestFrameworks: detectTestFrameworks(executionDirectory) };
  if ((stageName !== "implement" && stageName !== "review") || !existsSync(join(specDirectory, tddPlanFileName))) return undefined;
  const baseCommitSha = tddBaseCommitSha(specDirectory, executionDirectory);
  return stageName === "implement"
    ? { tddFilePaths: readTddRecord(executionDirectory, baseCommitSha)?.filePaths ?? [] }
    : {
        tddFilesChangedSinceUnmark: tddFilesChangedSinceUnmark(executionDirectory, baseCommitSha),
        existingTestFilesChangedByTdd: existingTestFilesChangedByTdd(executionDirectory, baseCommitSha),
      };
}

function defaultStagePrompt(
  stageDefinition: PipelineStageDefinition,
  specDirectory: string,
  taskDescription: string,
  executionDirectory: string,
): string {
  const baseCommitSha =
    stageDefinition.stageName === "review" ? readBaseCommitSha(specDirectory, executionDirectory) : undefined;
  return stageDefinition.buildPrompt(
    specDirectory,
    taskDescription,
    baseCommitSha,
    tddPromptContextFor(stageDefinition.stageName, specDirectory, executionDirectory),
  );
}

function stageSessionPrompt(
  stageDefinition: PipelineStageDefinition,
  specDirectory: string,
  taskDescription: string,
  executionDirectory: string,
  runInteractively: boolean,
  retryContextFileName?: string,
): string {
  const tddPromptContext = tddPromptContextFor(stageDefinition.stageName, specDirectory, executionDirectory);
  if (retryContextFileName && stageDefinition.buildRetryPrompt) {
    return stageDefinition.buildRetryPrompt(specDirectory, retryContextFileName, tddPromptContext);
  }
  if (runInteractively && stageDefinition.buildInteractivePrompt) {
    return stageDefinition.buildInteractivePrompt(specDirectory, taskDescription, tddPromptContext);
  }
  return defaultStagePrompt(stageDefinition, specDirectory, taskDescription, executionDirectory);
}

function stageDefinitionByName(stageName: string): PipelineStageDefinition {
  const stageDefinition = pipelineStages.find((candidate) => candidate.stageName === stageName);
  if (!stageDefinition) throw new Error(`unknown stage: ${stageName}`);
  return stageDefinition;
}

function readSpecArtifact(specDirectory: string, artifactFileName: string): string {
  const artifactPath = join(specDirectory, artifactFileName);
  return existsSync(artifactPath) ? readFileSync(artifactPath, "utf8") : "";
}

function nextSpecDirectoryName(workingDirectory: string, taskDescription: string): string {
  const specsRoot = join(workingDirectory, specsDirectoryName);
  const checkoutSpecNumbers = existsSync(specsRoot)
    ? readdirSync(specsRoot)
        .map((entry) => /^(\d{4})-/.exec(entry)?.[1])
        .filter((sequenceDigits): sequenceDigits is string => sequenceDigits !== undefined)
        .map(Number)
    : [];
  const highestExistingNumber = Math.max(
    0,
    ...checkoutSpecNumbers,
    ...existingRunBranchNumbers(workingDirectory),
    ...archivedRunNumbers(workingDirectory),
  );
  const sequenceNumber = String(highestExistingNumber + 1).padStart(4, "0");
  const slug = taskDescription
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `${sequenceNumber}-${slug}`;
}

// execSync's default 1 MB output buffer throws ENOBUFS on a passing but chatty suite, which
// read as a validation failure no implement retry could ever fix.
const validationOutputBufferBytes = 256 * 1024 * 1024;
const defaultValidationTimeoutSeconds = 30 * 60;

interface ValidationConfig {
  validationCommands: string[];
  timeoutSeconds: number;
}

// An unreadable config is an error, never an empty command list: skipping the gate would
// pass a change nothing checked.
type ParsedDevpipeConfig = { validationCommands?: unknown; validationTimeoutSeconds?: unknown };

// The gate's commands come from the commit the run started from when it has a readable
// .devpipe.json: the stage under test can rewrite the worktree's copy through Bash, and a
// gate must not be defined by what it gates. A repository without one at the base (or
// with a broken one) has nothing to protect, so the worktree's copy is used.
function baseCommitDevpipeConfig(workingDirectory: string, baseCommitSha: string | undefined): ParsedDevpipeConfig | undefined {
  if (baseCommitSha === undefined) return undefined;
  try {
    const baseConfigText = execFileSync("git", ["show", `${baseCommitSha}:./.devpipe.json`], {
      cwd: workingDirectory,
      stdio: "pipe",
    }).toString();
    const baseConfig = JSON.parse(baseConfigText);
    const configPath = join(workingDirectory, devpipeConfigFileName);
    if (!existsSync(configPath) || readFileSync(configPath, "utf8") !== baseConfigText) {
      console.log(
        `validate: .devpipe.json changed during this run — using the validation commands of the base commit ${baseCommitSha.slice(0, 8)}`,
      );
    }
    return baseConfig;
  } catch {
    return undefined;
  }
}

function readValidationConfig(workingDirectory: string, baseCommitSha?: string): ValidationConfig {
  const configPath = join(workingDirectory, devpipeConfigFileName);
  let parsedConfig = baseCommitDevpipeConfig(workingDirectory, baseCommitSha);
  if (parsedConfig === undefined) {
    if (!existsSync(configPath)) return { validationCommands: [], timeoutSeconds: defaultValidationTimeoutSeconds };
    try {
      parsedConfig = JSON.parse(readFileSync(configPath, "utf8")) as ParsedDevpipeConfig;
    } catch {
      throw new Error(`validate: ${configPath} is not valid JSON — fix it, then resume --from validate`);
    }
  }
  const configuredTimeoutSeconds = parsedConfig.validationTimeoutSeconds;
  return {
    validationCommands: Array.isArray(parsedConfig.validationCommands) ? parsedConfig.validationCommands : [],
    timeoutSeconds:
      typeof configuredTimeoutSeconds === "number" && configuredTimeoutSeconds > 0
        ? configuredTimeoutSeconds
        : defaultValidationTimeoutSeconds,
  };
}

interface ValidationOutcome {
  passed: boolean;
  failureReport: string;
}

// "fail" is for a run meant to fail — the red check with markers removed — so the console
// shows a failing suite as the good outcome rather than an error.
export function runValidationCommands(
  workingDirectory: string,
  validationConfig: ValidationConfig,
  extraEnvironment: Record<string, string> = {},
  runLabel = "validate",
  expectedResult: SuiteResult = "pass",
): ValidationOutcome {
  const { validationCommands, timeoutSeconds } = validationConfig;
  // NODE_TEST_CONTEXT is node:test's own parent-to-child signal; inherited by a target's
  // `node --test` (devpipe run under a test runner) it forces TAP and drops every reporter.
  const commandEnvironment: NodeJS.ProcessEnv = { ...process.env, ...extraEnvironment };
  delete commandEnvironment.NODE_TEST_CONTEXT;
  const failureReports: string[] = [];
  for (const validationCommand of validationCommands) {
    try {
      execSync(validationCommand, {
        cwd: workingDirectory,
        stdio: "pipe",
        maxBuffer: validationOutputBufferBytes,
        timeout: timeoutSeconds * 1000,
        env: commandEnvironment,
      });
      console.log(
        expectedResult === "pass"
          ? `${paint("✓", "green", "bold")} ${paint(`${runLabel} pass — ${validationCommand}`, "green")}`
          : paint(`· ${runLabel} pass — ${validationCommand}`, "dim"),
      );
    } catch (validationError) {
      const interruptSignal = interruptSignalOfChildError(validationError);
      if (interruptSignal !== undefined) throw new RunInterruptedError(interruptSignal, runLabel);
      const executionError = validationError as { stdout?: Buffer; stderr?: Buffer; code?: string };
      const combinedOutput = `${executionError.stdout ?? ""}\n${executionError.stderr ?? ""}`;
      const outputTail = combinedOutput.split("\n").slice(-50).join("\n");
      const timeoutNote =
        executionError.code === "ETIMEDOUT"
          ? `\ntimed out after ${timeoutSeconds}s (validationTimeoutSeconds in .devpipe.json)`
          : "";
      failureReports.push(`FAILED: ${validationCommand}${timeoutNote}\n${outputTail}`);
      console.log(
        expectedResult === "pass"
          ? `${paint("✗", "red", "bold")} ${paint(`${runLabel} FAIL — ${validationCommand}`, "red")}`
          : `${paint("✓", "green", "bold")} ${paint(`${runLabel} fails as expected — ${validationCommand}`, "green")}`,
      );
    }
  }
  return { passed: failureReports.length === 0, failureReport: failureReports.join("\n\n") };
}

// AC2b rides validate: a tdd marker or placeholder left behind fails it like a failing test,
// so the report reaches validation.md and the implement retry loop unchanged.
export function runValidationNode(workingDirectory: string, baseCommitSha?: string): ValidationOutcome {
  const validationConfig = readValidationConfig(workingDirectory, baseCommitSha);
  const tddFailures = tddValidationFailures(workingDirectory, baseCommitSha);
  for (const tddFailure of tddFailures) console.log(`${paint("✗", "red", "bold")} ${paint(`validate ${tddFailure}`, "red")}`);
  if (validationConfig.validationCommands.length === 0) {
    console.log("validate: no validationCommands in .devpipe.json — skipping");
    return { passed: tddFailures.length === 0, failureReport: tddFailures.join("\n") };
  }
  const commandOutcome = runValidationCommands(workingDirectory, validationConfig);
  return {
    passed: commandOutcome.passed && tddFailures.length === 0,
    failureReport: [tddFailures.join("\n"), commandOutcome.failureReport].filter((report) => report !== "").join("\n\n"),
  };
}

export async function runStage(
  stageDefinition: PipelineStageDefinition,
  modelIdentifier: string,
  stagePrompt: string,
  specDirectory: string,
  workingDirectory: string,
  gitCheckpointEnabled = true,
): Promise<StageRunResult> {
  const stageStartTime = Date.now();
  let costUsd = 0;
  let numTurns = 0;
  let resultText = "";
  let endedEarlySubtype: string | undefined;
  let tokenUsage: StageTokenUsage | undefined;
  const usageLimitWatcher = new UsageLimitWatcher();
  const stageProgress = new StageProgress(stageDefinition.stageName, workingDirectory);
  stageProgress.start();

  try {
    for await (const message of query({
      prompt: stagePrompt,
      options: {
        ...claudeExecutableOptions(),
        cwd: workingDirectory,
        model: modelIdentifier,
        effort: stageEffortLevel,
        systemPrompt: stageDefinition.systemPrompt,
        allowedTools: stageDefinition.allowedTools,
        disallowedTools: stageDefinition.disallowedTools,
        mcpServers: stageDefinition.mcpServers,
        tools: stageToolSet(stageDefinition),
        maxTurns: stageDefinition.maximumTurns,
        permissionMode: "acceptEdits",
        settingSources: ["project"],
        hooks: buildStageHooks(
          stageDefinition.stageName,
          workingDirectory,
          specDirectory,
          stageDefinition.writeScope,
          gitCheckpointEnabled,
        ),
      },
    })) {
      usageLimitWatcher.observe(message);
      stageProgress.observe(message);
      if (message.type === "result") {
        resultText = "result" in message ? String(message.result ?? "") : "";
        costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
        numTurns = "num_turns" in message ? Number(message.num_turns ?? 0) : 0;
        tokenUsage = stageTokenUsageFromResult(message);
        // A capped or errored stage still falls through to its gate, which reads the
        // artifact it managed to write; stageOutputHaltReason stops the run when it wrote none.
        if (message.subtype !== "success") {
          endedEarlySubtype = message.subtype;
          stageProgress.print(paint(`  ■ stage ended early: ${message.subtype}`, "yellow", "bold"));
        }
      }
    }
  } catch (sessionError) {
    if (!usageLimitWatcher.limitReached) throw sessionError;
  } finally {
    stageProgress.stop();
  }
  if (usageLimitWatcher.limitReached) throw usageLimitWatcher.limitError(stageDefinition.stageName, modelIdentifier, costUsd);

  return {
    stageName: stageDefinition.stageName,
    modelIdentifier,
    interactive: false,
    costUsd,
    durationMs: Date.now() - stageStartTime,
    numTurns,
    resultText,
    endedEarlySubtype,
    tokenUsage,
  };
}

// Gates read files, so a stage that wrote nothing must not reach its gate: a review that
// died would be judged by the previous round's VERDICT:, and a plan that wrote no
// requirements.md has no OPEN: lines to halt on. A missing artifact always halts; an
// unchanged one halts only when the stage also ended early — a stage that finished and
// left its document as it was (a resumed run) made that choice. Implement is exempt: its
// notes are optional and the validate node is its gate.
export function stageOutputHaltReason(
  stageDefinition: Pick<PipelineStageDefinition, "stageName" | "outputArtifact">,
  endedEarlySubtype: string | undefined,
  changedDocuments: string[],
  specDirectory: string,
): string | undefined {
  if (stageDefinition.stageName === "implement") return undefined;
  const { stageName, outputArtifact } = stageDefinition;
  if (!existsSync(join(specDirectory, outputArtifact))) return `${stageName} ended without writing ${outputArtifact}`;
  if (endedEarlySubtype !== undefined && !changedDocuments.includes(outputArtifact)) {
    return `${stageName} ended early (${endedEarlySubtype}) and left ${outputArtifact} unchanged`;
  }
  return undefined;
}

// Trivial runs skip the stages that pay off only on intermediate and complex work. tdd needs
// no stub: a spec folder without plan.md is exactly today's implement (AC5).
const stagesSkippedOnTrivialTier = new Set<string>(["solution", "tdd"] satisfies StageName[]);

export function stageSkippedAtTier(stageName: string, complexityTier: ComplexityTier): boolean {
  return complexityTier === "trivial" && stagesSkippedOnTrivialTier.has(stageName);
}

function announceTrivialTierSkip(stageName: string, specDirectory: string): void {
  if (stageName === "solution") {
    if (!existsSync(join(specDirectory, solutionFileName))) {
      writeSpecFile(specDirectory, solutionFileName, "# Solution\n\nDECIDED: solution status-quo — trivial tier auto-select\n");
    }
    console.log(`\n${paint("━━ solution", "cyan")} ${paint("skipped: trivial tier — status-quo auto-selected", "dim")}`);
    return;
  }
  console.log(`\n${paint(`━━ ${stageName}`, "cyan")} ${paint("skipped: trivial tier", "dim")}`);
}

function solutionIsDecided(solutionDocument: string): boolean {
  return extractMarkerLines(solutionDocument, "DECIDED:").some((decidedLine) =>
    decidedLine.toLowerCase().includes("solution"),
  );
}

export interface NodeHaltDecision {
  haltReason: string;
  detailLines: string[];
  resumeNode: PipelineNodeName;
}

// Answering the open questions in the file is the go-ahead, so that halt resumes past the
// solution session, at tdd (which a trivial tier skips on its own).
export function solutionGateHaltDecision(specDirectory: string): NodeHaltDecision | undefined {
  const solutionDocument = readSpecArtifact(specDirectory, solutionFileName);
  const openSolutionLines = formatUnresolvedMarkerLines(solutionFileName, solutionDocument, "OPEN:");
  if (openSolutionLines.length > 0) {
    return { haltReason: "open questions in solution.md", detailLines: openSolutionLines, resumeNode: "tdd" };
  }
  if (!solutionIsDecided(solutionDocument)) {
    return { haltReason: "solution.md has no DECIDED: solution line", detailLines: [], resumeNode: "solution" };
  }
  return undefined;
}

function complexityOverrideLine(specDirectory: string): string {
  return `To run without tdd, set 'COMPLEXITY: trivial' in ${join(specDirectory, complexityFileName)} and resume --from tdd.`;
}

// AC2c, before any model is paid: tdd's tests need a command that runs them and a runner
// whose expected-failure marker code knows.
export function tddEntryHaltDecision(workingDirectory: string, specDirectory: string): NodeHaltDecision | undefined {
  const { validationCommands } = readValidationConfig(workingDirectory, tddBaseCommitSha(specDirectory, workingDirectory));
  if (validationCommands.length === 0) {
    return {
      haltReason: "tdd needs validationCommands in .devpipe.json to run the tests it writes",
      detailLines: [complexityOverrideLine(specDirectory)],
      resumeNode: "tdd",
    };
  }
  if (detectTestFrameworks(workingDirectory).length === 0) {
    return {
      haltReason: "tdd found no supported test framework (node:test, jest on jest-circus, vitest, RSpec via rspec-rails)",
      detailLines: [complexityOverrideLine(specDirectory)],
      resumeNode: "tdd",
    };
  }
  return undefined;
}

// An open question in plan.md is checked first: it is the more specific halt. A tdd run that
// committed no worktree file found nothing unit-testable, which on this tier means the router
// rated the task too high (AC7b); some criteria being untestable never halts.
export function tddExitHaltDecision(workingDirectory: string, specDirectory: string): NodeHaltDecision | undefined {
  const openPlanLines = formatUnresolvedMarkerLines(tddPlanFileName, readSpecArtifact(specDirectory, tddPlanFileName), "OPEN:");
  if (openPlanLines.length > 0) {
    return { haltReason: `open questions in ${tddPlanFileName}`, detailLines: openPlanLines, resumeNode: "tdd" };
  }
  if (readTddRecord(workingDirectory, tddBaseCommitSha(specDirectory, workingDirectory)) === undefined) {
    return {
      haltReason: "tdd wrote no test: it found no unit-testable behavior in this change",
      detailLines: [
        "A standard or deep run with nothing to unit-test means the router misrated the task.",
        complexityOverrideLine(specDirectory),
      ],
      resumeNode: "tdd",
    };
  }
  return undefined;
}

// The red check at implement's entry (AC2a), on every path into implement, so a hand fix
// resumed --from implement is checked too. After the unmark commit it is a no-op.
export function implementEntryHaltDecision(workingDirectory: string, specDirectory: string): NodeHaltDecision | undefined {
  const baseCommitSha = tddBaseCommitSha(specDirectory, workingDirectory);
  const redCheck = confirmTddTestsRed(workingDirectory, baseCommitSha, detectTestFrameworks(workingDirectory), (extraEnvironment, runLabel, expectedResult) => {
    const validationConfig = readValidationConfig(workingDirectory, baseCommitSha);
    if (validationConfig.validationCommands.length === 0) {
      return { passed: false, failureReport: "no validationCommands in .devpipe.json — the tdd tests cannot be run" };
    }
    return runValidationCommands(workingDirectory, validationConfig, extraEnvironment, runLabel, expectedResult);
  });
  if (redCheck.outcome === "confirmed") console.log(paint(redCheck.summaryLine, "dim"));
  if (redCheck.outcome !== "halt") return undefined;
  return {
    haltReason: `tdd red check: ${redCheck.haltReason}`,
    detailLines: [
      ...redCheck.detailLines,
      "Resume --from tdd to have the tests rewritten, or fix them by hand and resume --from implement — the check runs again.",
    ],
    resumeNode: "tdd",
  };
}

// AC7a: implement is told to write OPEN: only for a tdd test it judges wrong, but it also
// improvises one when blocked (a refused write, a missing tool). Any unanswered question halts,
// tdd run or not: on a trivial run validate would otherwise fail and retry into the same block.
export function implementExitHaltDecision(specDirectory: string): NodeHaltDecision | undefined {
  const openNoteLines = formatUnresolvedMarkerLines(implementationNotesFileName, readSpecArtifact(specDirectory, implementationNotesFileName), "OPEN:");
  if (openNoteLines.length === 0) return undefined;
  return {
    haltReason: "implement left open questions in implementation-notes.md",
    detailLines: [
      ...openNoteLines,
      "Answer each with a DECIDED: line directly under it, then resume. If you resolved it by hand in the worktree, resume --from validate instead.",
    ],
    resumeNode: "implement",
  };
}

function stageRunsInteractively(stageDefinition: PipelineStageDefinition, interactiveEnabled: boolean): boolean {
  return interactiveEnabled && stageDefinition.interactive === true && process.stdin.isTTY === true;
}

// The issue reference is recovered from issue.md rather than threaded through every
// caller: the manual --stages path has no other record of it.
function issueReferenceFromSpec(specDirectory: string): string | undefined {
  return /^# (?:Issue|Ticket) (\S+)/.exec(readSpecArtifact(specDirectory, issueFileName))?.[1];
}

export function formatEndOfRunMessage(archivePath: string): string {
  return (
    `next: merge without deleting the local branch, then run devpipe cleanup from the checkout — ` +
    `it refreshes the spec archive, adds cleanup.md and removes the worktree. Draft archive: ${archivePath}`
  );
}

export function formatEndOfRunMessageWithoutArchive(specDirectory: string): string {
  return (
    `next: merge without deleting the local branch, then run devpipe cleanup from the checkout — ` +
    `it archives the working specs, adds cleanup.md and removes the worktree. No draft archive: ` +
    `until then the only copy is ${specDirectory}`
  );
}

// Runs after the merge-request stage has written the summary (committed by the checkpoint
// hook) and merge-request.md: the summary's provenance frontmatter and the specs index are
// stamped by code, then push and MR creation follow — deterministic, never agent actions.
// publishArchivePath is undefined on --no-worktree runs: their spec folder is not lost to a
// worktree removal, and cleanup never acts on them.
export function publishAfterMergeRequest(
  specDirectory: string,
  executionDirectory: string,
  publishArchivePath: string | undefined,
  forge?: Forge,
): void {
  const bundleOutcome = finalizeKnowledgeBundle(
    executionDirectory,
    basename(specDirectory),
    issueReferenceFromSpec(specDirectory),
  );
  console.log(
    bundleOutcome.committed
      ? `specs: summary frontmatter stamped, specs/index.md refreshed`
      : bundleOutcome.summaryStamped || bundleOutcome.indexRefreshed
        ? `specs: summary frontmatter and index updated (not committed — check git status)`
        : `specs: summary frontmatter and index already current`,
  );
  const currentBranchName = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: executionDirectory })
    .toString()
    .trim();
  const publishOutcome =
    currentBranchName === "HEAD"
      ? ({ published: false, skipReason: "detached HEAD — no branch to publish" } as const)
      : publishMergeRequest(executionDirectory, currentBranchName, join(specDirectory, mergeRequestFileName), forge);
  console.log(
    !publishOutcome.published
      ? `publish: push skipped — ${publishOutcome.skipReason}`
      : publishOutcome.mergeRequestUrl
        ? `publish: pushed ${publishOutcome.branchName}; MR ${publishOutcome.mergeRequestUrl}`
        : `publish: pushed ${publishOutcome.branchName}; MR not opened — ${publishOutcome.mergeRequestSkipReason}`,
  );
  writeSpecFile(specDirectory, publishRecordFileName, publishOutcomeMarkdown(publishOutcome));
  if (publishArchivePath === undefined) return;
  // Push and MR already happened and cleanup retries the archive, so a failure here
  // warns and never halts the run.
  try {
    archiveSpecFolder(specDirectory, publishArchivePath);
  } catch (archiveError) {
    const failureReason = archiveError instanceof Error ? archiveError.message : String(archiveError);
    console.log(`archive: failed — ${failureReason}; the working specs are only at ${specDirectory}`);
    console.log(formatEndOfRunMessageWithoutArchive(specDirectory));
    return;
  }
  console.log(`archive: ${publishArchivePath}`);
  console.log(formatEndOfRunMessage(publishArchivePath));
}

// Where a stage runs and which checkout it belongs to: the worktree is where the session
// works, the checkout path is what runs.jsonl and observations.jsonl record as the repository.
interface StageLocation {
  specDirectory: string;
  workingDirectory: string;
  repositoryPath: string;
}

// Every exit of a stage harvests its observations except a signal (decided 2026-12-01): the
// signal listener exits before any finally runs, and a RunInterruptedError thrown from a
// killed child is skipped here, so the next stage's harvest picks those lines up instead.
async function runAgentNode(
  nodeName: PipelineNodeName,
  modelIdentifier: string,
  stagePrompt: string,
  stageLocation: StageLocation,
  stageResults: StageRunResult[],
  interactive = false,
  stagePosition?: StagePosition,
): Promise<string | undefined> {
  const { specDirectory, repositoryPath } = stageLocation;
  let stageInterrupted = false;
  const stageStartedAt = new Date();
  try {
    return await runAgentNodeStage(nodeName, modelIdentifier, stagePrompt, stageLocation, stageResults, interactive, stagePosition);
  } catch (stageError) {
    stageInterrupted = stageError instanceof RunInterruptedError;
    throw stageError;
  } finally {
    if (!stageInterrupted) {
      harvestObservations({
        workingFolder: specDirectory,
        specName: basename(specDirectory),
        stageName: nodeName,
        modelIdentifier,
        repositoryPath,
        attributeWritersByCheckpointCommits: true,
        stageStartedAt,
      });
    }
  }
}

async function runAgentNodeStage(
  nodeName: PipelineNodeName,
  modelIdentifier: string,
  stagePrompt: string,
  { specDirectory, workingDirectory }: StageLocation,
  stageResults: StageRunResult[],
  interactive: boolean,
  stagePosition: StagePosition | undefined,
): Promise<string | undefined> {
  const stageDefinition = stageDefinitionByName(nodeName);
  console.log(formatStageBanner(stageDefinition.stageName, modelIdentifier, interactive ? "ai+human" : "ai", stagePosition));
  const humanSpecEdits = collectHumanSpecEdits(specDirectory);
  if (humanSpecEdits) {
    console.log(`${paint("you", "green", "bold")} ${paint(`edited ${humanSpecEdits.changedFiles.join(", ")}`, "green")}`);
  }
  const promptWithHumanEdits = humanSpecEdits ? humanEditNotice(humanSpecEdits, specDirectory) + stagePrompt : stagePrompt;
  if (nodeName === "review") {
    const retiredReviewFileNames = retirePreviousReview(specDirectory);
    if (retiredReviewFileNames.length > 0) {
      console.log(paint(`review: previous round kept as ${retiredReviewFileNames.join(", ")}`, "dim"));
    }
  }
  const uncommittedEntriesBeforeStage = uncommittedRepositoryEntries(workingDirectory);
  const headShaBeforeStage = repositoryHeadSha(workingDirectory);
  const specDocumentsBeforeStage = snapshotSpecDocuments(specDirectory);
  const stageResult = interactive
    ? await runInteractiveStage(stageDefinition, modelIdentifier, promptWithHumanEdits, specDirectory, workingDirectory)
    : await runStage(stageDefinition, modelIdentifier, promptWithHumanEdits, specDirectory, workingDirectory);
  stageResults.push(stageResult);
  console.log(formatStageDone(stageResult.stageName, stageResult.costUsd, stageResult.numTurns, stageResult.durationMs));
  if (stageDefinition.writeScope === "repository") {
    commitAllRepositoryChanges(workingDirectory, checkpointCommitSubject(stageDefinition.stageName, "changes made via Bash"));
  } else if (canonicalPath(workingDirectory).startsWith(canonicalPath(devpipeHomeDirectory()))) {
    // Only in a run worktree, where every change is the run's: in a --no-worktree checkout
    // a file that appeared during the stage may be the human's own work in progress.
    const leftoverPaths = setAsideStageLeftovers(workingDirectory, specDirectory, stageDefinition.stageName, uncommittedEntriesBeforeStage);
    if (leftoverPaths.length > 0) {
      console.log(
        paint(
          `  ■ ${stageDefinition.stageName} changed the worktree — moved to ${join(specDirectory, "stage-leftovers")}, tree restored: ` +
            leftoverPaths.join(", "),
          "yellow",
        ),
      );
    }
  } else {
    const leftoverEntries = uncommittedRepositoryEntries(workingDirectory).filter(
      (statusEntry) => !uncommittedEntriesBeforeStage.includes(statusEntry),
    );
    if (leftoverEntries.length > 0) {
      console.log(
        paint(
          `  ■ ${stageDefinition.stageName} left uncommitted changes in the checkout — not committed, not pushed: ` +
            leftoverEntries.join(", "),
          "yellow",
        ),
      );
    }
  }
  console.log(stageEndFormatLintReport(specDirectory, specDocumentsBeforeStage));
  if (nodeName === "review") {
    console.log(
      reviewMapReport(specDirectory, () =>
        reviewMapChangedPaths(workingDirectory, readBaseCommitSha(specDirectory, workingDirectory), specDirectory),
      ),
    );
  }
  // A spec-folder stage has no business committing: a moved branch head means commits no
  // gate has seen, and only a human can say whether they stay.
  const headShaAfterStage = repositoryHeadSha(workingDirectory);
  if (stageDefinition.writeScope === "spec-folder" && headShaBeforeStage !== headShaAfterStage) {
    return (
      `${stageDefinition.stageName} moved the branch head (${headShaBeforeStage?.slice(0, 8)} → ${headShaAfterStage?.slice(0, 8)}) — ` +
      `inspect the commits, then keep them or git reset --hard ${headShaBeforeStage?.slice(0, 8)}`
    );
  }
  return stageOutputHaltReason(
    stageDefinition,
    stageResult.endedEarlySubtype,
    changedSpecDocuments(specDocumentsBeforeStage, specDirectory),
    specDirectory,
  );
}

// Print-only (specs/0020): the lint never gates, reroutes, or reaches a prompt or spec file;
// it moves the archive-time signal to the stage that caused the drift. The snapshot is taken
// after human edits are collected, so pre-stage edits are not attributed to the stage, while
// edits made inside an interactive session are — that session is joint work.
export function stageEndFormatLintReport(specDirectory: string, specDocumentsBeforeStage: SpecDocumentSnapshot): string {
  try {
    return formatStageLintReport(
      lintSpecFolder(specDirectory),
      changedSpecDocuments(specDocumentsBeforeStage, specDirectory),
    );
  } catch (lintError) {
    return paint(`format: lint failed — ${lintError instanceof Error ? lintError.message : String(lintError)}`, "dim");
  }
}

// The changed files the map must place: name-only with rename detection lists a renamed file
// by its new path and a deleted one by its old path, without --stat's truncated names. Paths
// inside the spec folder are the run's working documents, never reviewed code.
export function reviewMapChangedPaths(repositoryDirectory: string, diffRange: string, specDirectory?: string): string[] {
  const changedPaths = execFileSync("git", ["diff", "--name-only", "-M", "-z", diffRange], { cwd: repositoryDirectory, stdio: "pipe" })
    .toString()
    .split("\0")
    .filter((changedPath) => changedPath !== "");
  if (specDirectory === undefined) return changedPaths;
  const specFolderPrefix = `${relative(canonicalPath(repositoryDirectory), canonicalPath(specDirectory))}/`;
  return changedPaths.filter((changedPath) => !changedPath.startsWith(specFolderPrefix));
}

// Print-only (AC3), like the format line: a failure to compute it is printed, never raised.
export function reviewMapReport(specDirectory: string, readChangedPaths: () => string[]): string {
  try {
    return formatReviewMapReport(reviewMapFindings(readChangedPaths(), specDirectory));
  } catch (reviewMapError) {
    return paint(`review map: check failed — ${reviewMapError instanceof Error ? reviewMapError.message : String(reviewMapError)}`, "dim");
  }
}

export interface ReviewMapHaltDecision {
  haltReason: string;
  detailLines: string[];
  resumeNode: PipelineNodeName;
  retryContextFileName?: string;
}

// The AC8 halts run after the verdict gate and before its edge, pre-empting another implement
// round. Resuming at the node the verdict would have chosen is the human's go-ahead; only a
// missing tier 1 file needs the review itself rerun.
export function reviewMapHaltDecision(
  specDirectory: string,
  verdict: ReviewVerdict,
): ReviewMapHaltDecision | undefined {
  const haltCondition = reviewMapHaltCondition(specDirectory);
  if (!haltCondition) return undefined;
  const { haltReason, detailLines } = haltCondition;
  if (haltCondition.reviewMustRerun) return { haltReason, detailLines, resumeNode: "review" };
  if (verdict === "APPROVE") return { haltReason, detailLines, resumeNode: "merge-request" };
  return { haltReason, detailLines, resumeNode: "implement", retryContextFileName: reviewFileName };
}

export type ReviewGateResult =
  | { haltOutcome: string; verdict?: undefined }
  | { haltOutcome?: undefined; verdict: ReviewVerdict };

// The implement model the REQUEST_CHANGES edge would run next, for a map halt that pre-empts
// the edge: a failed review still costs the rung it would have cost. A step that needs
// permission is not taken — the map halt asks the human one question, and climbing past the
// auto-escalation cap keeps its own approval halt at the next failed gate.
export function implementModelAfterPreemptedReviewEdge(
  currentImplementModelIdentifier: string,
  startingImplementModelIdentifier: string,
  sameModelRetrySpent: boolean,
): string {
  const retryStep = resolveRetryStep(currentImplementModelIdentifier, startingImplementModelIdentifier, sameModelRetrySpent);
  return retryStep.decision === "escalate" ? retryStep.nextModelIdentifier : currentImplementModelIdentifier;
}

function issueResumeFlagsOf(issueReference: string | undefined): string {
  return issueReference ? ` --issue ${issueReference}` : "";
}

// Built from the issue reference, never from the persistent flags: those already carry
// --implement-model after an override, and the resume command must name exactly one.
export function implementResumeFlagsAfterPreemptedReviewEdge(
  issueReference: string | undefined,
  currentImplementModelIdentifier: string,
  startingImplementModelIdentifier: string,
  sameModelRetrySpent: boolean,
): string {
  const implementModelOfReviewEdge = implementModelAfterPreemptedReviewEdge(
    currentImplementModelIdentifier,
    startingImplementModelIdentifier,
    sameModelRetrySpent,
  );
  return `${issueResumeFlagsOf(issueReference)} --implement-model ${implementModelOfReviewEdge}`;
}

// The one gate every review end passes, in the loop and on --stages runs, before its verdict's
// edge. Order matters: a missing verdict halts first, since a map is not judged without a
// review; the AC8 map halts come next, so they pre-empt the REQUEST_CHANGES → implement edge
// and the loop's iteration cap, which callers consult only once a verdict is returned.
// implementResumeFlags replace the persistent flags on a halt that resumes at implement, so
// the loop can name the model its edge would have run.
export function reviewGateBeforeVerdictEdge(
  specDirectory: string,
  persistentResumeFlags: string,
  implementResumeFlags = persistentResumeFlags,
): ReviewGateResult {
  const verdict = reviewVerdict(readSpecArtifact(specDirectory, reviewFileName));
  if (verdict === "MISSING") {
    return { haltOutcome: haltPipeline("review.md has no VERDICT line", [], specDirectory, "review", persistentResumeFlags) };
  }
  const haltDecision = reviewMapHaltDecision(specDirectory, verdict);
  if (!haltDecision) return { verdict };
  const retryContextFlag = haltDecision.retryContextFileName ? ` --retry-context ${haltDecision.retryContextFileName}` : "";
  const resumeFlags = haltDecision.resumeNode === "implement" ? implementResumeFlags : persistentResumeFlags;
  return {
    haltOutcome: haltPipeline(
      haltDecision.haltReason,
      haltDecision.detailLines,
      specDirectory,
      haltDecision.resumeNode,
      `${resumeFlags}${retryContextFlag}`,
    ),
  };
}

function haltPipeline(
  haltReason: string,
  detailLines: string[],
  specDirectory: string,
  resumeNode: PipelineNodeName,
  resumeFlags = "",
): string {
  return haltWithResumeCommand(haltReason, detailLines, specDirectory, resumeCommand(specDirectory, resumeFlags, `--from ${resumeNode}`));
}

function haltWithResumeCommand(haltReason: string, detailLines: string[], specDirectory: string, resumeCommandText: string): string {
  console.log(`\n${paint(`■ HALT: ${haltReason}`, "yellow", "bold")}`);
  for (const detailLine of detailLines) console.log(detailLine);
  console.log(`\nResolve in ${specDirectory}, then resume with:\n  ${resumeCommandText}`);
  return `halt: ${haltReason}`;
}

// resumeTarget is `--from <node>`, or `--stages <list>` for a manual run.
function resumeCommand(specDirectory: string, resumeFlags: string, resumeTarget: string): string {
  return `devpipe${resumeFlags} --spec ${basename(specDirectory)} ${resumeTarget}`;
}

const usageLimitHaltDetail =
  "Resuming re-runs the halted stage from its start; any partial edits it made stay in place.";

function haltManualStagesOnUsageLimit(
  usageLimitError: UsageLimitReachedError,
  onlyStages: string[],
  specDirectory: string,
  persistentResumeFlags: string,
): string {
  // The first router call is not a pipeline stage: its index is -1, so every requested stage
  // remains. The second runs after plan's gate, so plan is done and the stages after it remain.
  const haltedStageIndex =
    usageLimitError.stageName === requirementsRoutingStepName
      ? pipelineStages.findIndex((stageDefinition) => stageDefinition.stageName === "plan") + 1
      : pipelineStages.findIndex((stageDefinition) => stageDefinition.stageName === usageLimitError.stageName);
  const remainingStages = pipelineStages
    .filter((stageDefinition, stageIndex) => stageIndex >= haltedStageIndex && onlyStages.includes(stageDefinition.stageName))
    .map((stageDefinition) => stageDefinition.stageName);
  console.log(`\n${paint(`■ HALT: ${usageLimitError.message}`, "yellow", "bold")}\n${usageLimitHaltDetail}`);
  console.log(
    `\nResume with:\n  devpipe${persistentResumeFlags} ` +
      `--spec ${basename(specDirectory)} --stages ${remainingStages.join(",")}`,
  );
  return `halt: ${usageLimitError.message}`;
}

export interface RunPipelineOptions {
  onlyStages?: string[];
  resumeSpecDirectoryName?: string;
  startNode?: PipelineNodeName;
  interactiveEnabled?: boolean;
  worktreeEnabled?: boolean;
  issueMarkdown?: string;
  issueExtrasMarkdown?: string;
  // Built by index.ts from the fetched ticket (specs/0031): the summary trigger and cap counts.
  ticketContextRecord?: TicketContextRecord;
  // Replaced only by tests, like the router's classifier: the step's trigger, outcomes and
  // halt are what they pin, at zero tokens.
  askTicketSummary?: typeof askTicketSummaryModel;
  issueReference?: string;
  publishTicketOverride?: boolean;
  implementModelOverride?: string;
  retryContextFileName?: string;
  // Replaced only by tests: stand-in implementations of the two contracts, in place of the
  // project's own forge and tracker.
  collaborators?: RunCollaborators;
  // Set only by the eval harness (specs/0021): a stage eval runs at one fixed tier so a
  // failure points at the stage, never at the router's choice that run.
  pinnedComplexityTier?: ComplexityTier;
  // Replaced only by tests: the first and second router calls (specs/0032).
  classifyTask?: typeof classifyTaskComplexity;
  classifyRequirements?: typeof classifyRequirementsComplexity;
  // --route-tier: the human's answer to a held second rating. Recorded in complexity.md, so it
  // is never threaded into later resume commands.
  approvedRouteTier?: ComplexityTier;
}

export async function runPipeline(
  requestedTaskDescription: string,
  workingDirectory: string,
  runOptions: RunPipelineOptions = {},
): Promise<StageRunResult[]> {
  const {
    onlyStages,
    resumeSpecDirectoryName,
    startNode,
    interactiveEnabled = true,
    worktreeEnabled = true,
    issueMarkdown,
    issueExtrasMarkdown,
    ticketContextRecord,
    askTicketSummary = askTicketSummaryModel,
    issueReference,
    publishTicketOverride,
    implementModelOverride,
    retryContextFileName: resumeRetryContextFileName,
    pinnedComplexityTier,
    collaborators = {},
    classifyTask = classifyTaskComplexity,
    classifyRequirements = classifyRequirementsComplexity,
    approvedRouteTier,
  } = runOptions;
  const runStartedAt = new Date();
  const specDirectoryName = resumeSpecDirectoryName ?? nextSpecDirectoryName(workingDirectory, requestedTaskDescription);
  const runStepTracker: RunStepTracker = { currentStep: "worktree" };
  // Threaded into every halt's printed resume command: flags that must survive
  // a halt/resume cycle or the resumed run silently loses the issue link or
  // reverts implement to the routed model. The escalation-approval halt uses
  // issueResumeFlags alone so its fresh --implement-model is the only one.
  const issueResumeFlags = issueResumeFlagsOf(issueReference);
  const persistentResumeFlags =
    issueResumeFlags +
    (implementModelOverride ? ` --implement-model ${implementModelOverride}` : "");
  const stageResults: StageRunResult[] = [];
  const escalationEvents: string[] = [];
  let runStart: RunStartContext | undefined;
  // complexityTier is the tier in force: the first rating's until the second applies.
  let complexityTier: ComplexityTier | undefined;
  let firstComplexityTier: ComplexityTier | undefined;
  let routingDecision: RoutingDecision | undefined;
  let requirementsRoutingDecision: RoutingDecision | undefined;
  let ticketContextLog: RunLogTicketContext | null = null;
  let pipelineOutcome = "error: unknown";
  // Where a usage-limit halt resumes: the node whose session hit the limit,
  // with the flags that reproduce its exact attempt (model, retry context).
  let usageLimitResumeNode: PipelineNodeName = startNode ?? "plan";
  let usageLimitResumeFlags = persistentResumeFlags;

  // One line per run invocation (specs/0005): the `finally` and the signal listener both
  // end here, and whichever comes first writes it.
  let runLogAppended = false;
  const appendRunLogOnce = (): void => {
    if (runLogAppended) return;
    runLogAppended = true;
    appendRunLogEntry(
      runLogLineFor(
        {
          runStartedAt,
          repositoryPath: workingDirectory,
          specDirectoryName,
          taskDescription: runStart?.taskDescription ?? requestedTaskDescription,
          complexityTier,
          routingDecision,
          requirementsRoutingDecision,
          ticketContextLog,
          resumedFromNode: startNode,
          manualStages: onlyStages,
          escalationEvents,
        },
        pipelineOutcome,
        stageResults,
      ),
    );
  };
  // On a signal the run writes its line and exits at once: no stage teardown, no waiting on
  // the stage session; stage entries finished before the signal are kept.
  const removeRunInterruptListeners = installRunInterruptListeners((signal) => {
    pipelineOutcome = interruptedRunOutcome(signal, runStepTracker.currentStep);
    appendRunLogOnce();
    process.exit(interruptExitCode(signal));
  });

  try {
    const resumed = resumeSpecDirectoryName !== undefined;
    runStart = startRun(
      requestedTaskDescription,
      workingDirectory,
      specDirectoryName,
      {
        worktreeEnabled,
        resumed,
        issueMarkdown,
        issueExtrasMarkdown,
        resumeRetryContextFileName,
      },
      runStepTracker,
    );
    const { executionDirectory, specDirectory, publishArchivePath, taskDescription } = runStart;
    const stageLocation: StageLocation = { specDirectory, workingDirectory: executionDirectory, repositoryPath: workingDirectory };

    // After startRun, not inside it: the call is async, a usage limit must reach the halting
    // catch below (it needs runStart), and base-commit.md must exist before any halt so the
    // resume finds it. Fresh runs only — a resume never resummarizes or re-checks (AC7).
    if (!resumed && issueMarkdown && ticketContextRecord) {
      const { summaryTriggered, ...capCounts } = ticketContextRecord;
      ticketContextLog = { ...capCounts, summaryOutcome: "not-triggered", summaryRatio: null };
      if (summaryTriggered) {
        runStepTracker.currentStep = ticketSummaryStepName;
        const summaryHalt = await runTicketSummaryStep(
          { issueMarkdown, issueExtrasMarkdown, specDirectory, executionDirectory },
          askTicketSummary,
          ticketContextLog,
          stageResults,
        );
        if (summaryHalt) {
          pipelineOutcome = haltPipeline(summaryHalt.haltReason, summaryHalt.detailLines, specDirectory, "plan", persistentResumeFlags);
          return stageResults;
        }
      }
    }

    if (approvedRouteTier !== undefined) applyApprovedRouteTier(specDirectory, approvedRouteTier);
    runStepTracker.currentStep = "route";
    routingDecision = await resolveComplexityTier(
      routerInputForRun(taskDescription, specDirectory),
      executionDirectory,
      specDirectory,
      stageResults,
      pinnedComplexityTier,
      classifyTask,
    );
    complexityTier = routingDecision.complexityTier;
    const recordedFirstTier = recordedFirstRatingTier(readSpecArtifact(specDirectory, complexityFileName));
    firstComplexityTier = isComplexityTier(recordedFirstTier) ? recordedFirstTier : complexityTier;

    // specs/0032: the second rating, once per run, before the first node after plan. Its tier
    // replaces complexityTier only when it moves at most one rung; a halt resumes at that node.
    const routeOnRequirements = async (
      resumeFlags: string,
      resumeTarget: string,
    ): Promise<RequirementsRoutingHalt | undefined> => {
      if (complexityTier === undefined) return undefined;
      const routingState = requirementsRoutingState(specDirectory, pinnedComplexityTier !== undefined);
      if (routingState === "hand-edited") {
        // complexityTier was read before plan ran, so an edit made during plan is applied here.
        complexityTier = parseComplexityTier(readSpecArtifact(specDirectory, complexityFileName));
        console.log(`route: ${complexityTier} binds — complexity.md was edited by hand, so no second rating is asked`);
      }
      if (routingState !== "due") return undefined;
      const firstTier = complexityTier;
      runStepTracker.currentStep = requirementsRoutingStepName;
      const requirementsRouting = await resolveRequirementsTier(
        specDirectory,
        executionDirectory,
        firstTier,
        stageResults,
        classifyRequirements,
      );
      if (requirementsRouting.routing === "failed") {
        return {
          haltReason: requirementsRouting.haltReason,
          detailLines: [
            "No fallback tier applies to the second rating. Resuming asks the router again; to keep the first " +
              `tier without asking, edit ${join(specDirectory, complexityFileName)} (any hand edit binds) and resume.`,
          ],
          extraResumeFlags: "",
        };
      }
      requirementsRoutingDecision = requirementsRouting.decision;
      const secondTier = requirementsRouting.decision.complexityTier;
      if (requirementsRouting.routing === "held") {
        return {
          haltReason: `route tier jump ${firstTier} → ${secondTier} needs approval`,
          detailLines: [
            `The second rating, on requirements.md, is two rungs from the first; the run moves one rung on its own, never two.`,
            `The resume command below approves ${secondTier}. To keep ${firstTier} instead:`,
            `  ${resumeCommand(specDirectory, `${resumeFlags} --route-tier ${firstTier}`, resumeTarget)}`,
            `Resuming without --route-tier keeps ${firstTier} too, and editing line 1 of complexity.md sets any tier; none of these re-rates.`,
          ],
          extraResumeFlags: ` --route-tier ${secondTier}`,
        };
      }
      complexityTier = secondTier;
      return undefined;
    };

    if (onlyStages) {
      pipelineOutcome = await runManualStageSequence(
        taskDescription,
        stageLocation,
        onlyStages,
        () => complexityTier!,
        routeOnRequirements,
        interactiveEnabled,
        stageResults,
        persistentResumeFlags,
        publishArchivePath,
        runStepTracker,
        collaborators.forge,
      );
      return stageResults;
    }

    let currentNode: PipelineNodeName = startNode ?? "plan";
    let validationRetryCount = 0;
    let reviewIterationCount = 0;
    let retryContextFileName: string | undefined = resumeRetryContextFileName;
    const webResearchCompletedStages = new Set<PipelineNodeName>();
    let requirementsRoutingAsked = false;
    // Re-derived once the second rating applies, before implement can have run or escalated.
    let startingImplementModelIdentifier =
      implementModelOverride ?? modelForStageAtTier("implement", complexityTier);
    let implementModelIdentifier = startingImplementModelIdentifier;
    if (implementModelOverride) console.log(`route: implement model override — ${implementModelOverride}`);

    // Returns true when the run halted for escalation approval; the caller
    // must stop the transition loop. An "at-top" decision retries on the same
    // model — the retry caps still bound the number of attempts.
    let sameModelRetrySpent = false;
    const escalateImplementModel = (retryReason: string): boolean => {
      const escalationStep = resolveRetryStep(
        implementModelIdentifier,
        startingImplementModelIdentifier,
        sameModelRetrySpent,
      );
      if (escalationStep.decision === "retry-same-model") {
        sameModelRetrySpent = true;
        escalationEvents.push(`implement ${implementModelIdentifier} retried on the same model (${retryReason})`);
        return false;
      }
      if (escalationStep.decision === "approval-required") {
        const retryContextResumeFlag = retryContextFileName ? ` --retry-context ${retryContextFileName}` : "";
        pipelineOutcome = haltPipeline(
          `escalating implement to ${escalationStep.nextModelIdentifier} requires permission (${retryReason})`,
          [
            `Auto-escalation is capped at one rung above the starting model (${startingImplementModelIdentifier}) and never enters fable on its own; the one same-model retry of this run is spent.`,
            `The resume command below approves the escalation. To decline it: set --implement-model ${implementModelIdentifier} to retry the current model, drop the flag to fall back to the routed model, or fix the failure by hand in the worktree and resume --from validate.`,
          ],
          specDirectory,
          "implement",
          `${issueResumeFlags}${retryContextResumeFlag} --implement-model ${escalationStep.nextModelIdentifier}`,
        );
        return true;
      }
      if (escalationStep.decision === "escalate") {
        escalationEvents.push(
          `implement ${implementModelIdentifier} → ${escalationStep.nextModelIdentifier} (${retryReason})`,
        );
        implementModelIdentifier = escalationStep.nextModelIdentifier;
      }
      return false;
    };

    while (true) {
    if (currentNode !== "plan" && !requirementsRoutingAsked) {
      requirementsRoutingAsked = true;
      usageLimitResumeNode = currentNode;
      usageLimitResumeFlags = persistentResumeFlags;
      const requirementsHalt = await routeOnRequirements(persistentResumeFlags, `--from ${currentNode}`);
      if (requirementsHalt) {
        pipelineOutcome = haltPipeline(
          requirementsHalt.haltReason,
          requirementsHalt.detailLines,
          specDirectory,
          currentNode,
          `${persistentResumeFlags}${requirementsHalt.extraResumeFlags}`,
        );
        return stageResults;
      }
      if (!implementModelOverride) {
        startingImplementModelIdentifier = modelForStageAtTier("implement", complexityTier);
        implementModelIdentifier = startingImplementModelIdentifier;
      }
    }
    runStepTracker.currentStep = currentNode;
    if (stageSkippedAtTier(currentNode, complexityTier)) {
      announceTrivialTierSkip(currentNode, specDirectory);
      currentNode = currentNode === "solution" ? "tdd" : "implement";
      continue;
    }

    const nodeEntryHalt =
      currentNode === "tdd"
        ? tddEntryHaltDecision(executionDirectory, specDirectory)
        : currentNode === "implement"
          ? implementEntryHaltDecision(executionDirectory, specDirectory)
          : undefined;
    if (nodeEntryHalt) {
      pipelineOutcome = haltPipeline(nodeEntryHalt.haltReason, nodeEntryHalt.detailLines, specDirectory, nodeEntryHalt.resumeNode, persistentResumeFlags);
      return stageResults;
    }

    if (currentNode === "validate") {
      console.log(
        formatStageBanner("validate", "code gate", "code", {
          currentIndex: pipelineNodeNames.indexOf("validate"),
          totalNodes: pipelineNodeNames.length,
        }),
      );
      const validationOutcome = runValidationNode(executionDirectory, recordedBaseCommitSha(specDirectory));
      if (validationOutcome.passed) {
        currentNode = "review";
        continue;
      }
      if (validationRetryCount >= maximumValidationRetries) {
        // Rewrite validation.md with the final attempt's report before halting:
        // the file otherwise still holds the previous report — the one the last
        // implement run already addressed — and a --retry-context resume would
        // feed the model stale failures.
        writeSpecFile(
          specDirectory,
          validationFileName,
          `# Validation failures (final attempt)\n\n${validationOutcome.failureReport}\n`,
        );
        pipelineOutcome = haltPipeline(
          `validation still failing after ${maximumValidationRetries} retries`,
          [validationOutcome.failureReport],
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context validation.md`,
        );
        return stageResults;
      }
      validationRetryCount += 1;
      writeSpecFile(
        specDirectory,
        validationFileName,
        `# Validation failures (attempt ${validationRetryCount})\n\n${validationOutcome.failureReport}\n`,
      );
      retryContextFileName = validationFileName;
      if (escalateImplementModel(`validation retry ${validationRetryCount}`)) return stageResults;
      currentNode = "implement";
      continue;
    }

    const stageDefinition = stageDefinitionByName(currentNode);
    const runInteractively = retryContextFileName === undefined && stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stagePrompt = stageSessionPrompt(
      stageDefinition,
      specDirectory,
      taskDescription,
      executionDirectory,
      runInteractively,
      retryContextFileName,
    );
    usageLimitResumeNode = currentNode;
    usageLimitResumeFlags =
      currentNode === "implement"
        ? `${issueResumeFlags}${retryContextFileName ? ` --retry-context ${retryContextFileName}` : ""}` +
          ` --implement-model ${implementModelIdentifier}`
        : persistentResumeFlags;
    retryContextFileName = undefined;

    const nodeModelIdentifier =
      currentNode === "implement" ? implementModelIdentifier : modelForStageAtTier(currentNode, complexityTier);
    const stageOutputHalt = await runAgentNode(
      currentNode,
      nodeModelIdentifier,
      stagePrompt,
      stageLocation,
      stageResults,
      runInteractively,
      { currentIndex: pipelineNodeNames.indexOf(currentNode), totalNodes: pipelineNodeNames.length },
    );
    if (stageOutputHalt) {
      pipelineOutcome = haltPipeline(stageOutputHalt, [], specDirectory, currentNode, usageLimitResumeFlags);
      return stageResults;
    }

    if (currentNode === "plan" || currentNode === "research") {
      const emittedArtifactFileName = currentNode === "plan" ? requirementsFileName : researchFileName;
      const needsWebQuestions = extractUnresolvedMarkerLines(
        readSpecArtifact(specDirectory, emittedArtifactFileName),
        "NEEDS-WEB:",
      );
      if (needsWebQuestions.length > 0) {
        if (webResearchCompletedStages.has(currentNode)) {
          console.log(
            `web-research: NEEDS-WEB lines remain in ${emittedArtifactFileName} after one round — continuing (cap 1 per stage)`,
          );
        } else {
          webResearchCompletedStages.add(currentNode);
          runStepTracker.currentStep = "web-research";
          const webResearchStage = stageDefinitionByName("web-research");
          const webResearchOutputHalt = await runAgentNode(
            "web-research",
            modelForStageAtTier("web-research", complexityTier),
            webResearchStage.buildPrompt(specDirectory, needsWebQuestions.join("\n")),
            stageLocation,
            stageResults,
          );
          if (webResearchOutputHalt) {
            pipelineOutcome = haltPipeline(webResearchOutputHalt, [], specDirectory, currentNode, persistentResumeFlags);
            return stageResults;
          }
          retryContextFileName = webResearchFileName;
          continue;
        }
      }
    }

    if (currentNode === "plan") {
      const openQuestionLines = formatUnresolvedMarkerLines(requirementsFileName, readSpecArtifact(specDirectory, requirementsFileName), "OPEN:");
      if (openQuestionLines.length > 0) {
        pipelineOutcome = haltPipeline(
          "open questions in requirements.md",
          openQuestionLines,
          specDirectory,
          "research",
          persistentResumeFlags,
        );
        return stageResults;
      }
      currentNode = "research";
    } else if (currentNode === "research") {
      currentNode = "solution";
    } else if (currentNode === "solution" || currentNode === "tdd" || currentNode === "implement") {
      const nodeExitHalt =
        currentNode === "solution"
          ? solutionGateHaltDecision(specDirectory)
          : currentNode === "tdd"
            ? tddExitHaltDecision(executionDirectory, specDirectory)
            : implementExitHaltDecision(specDirectory);
      if (nodeExitHalt) {
        // usageLimitResumeFlags still holds this node's attempt flags: implement's model survives.
        pipelineOutcome = haltPipeline(
          nodeExitHalt.haltReason,
          nodeExitHalt.detailLines,
          specDirectory,
          nodeExitHalt.resumeNode,
          nodeExitHalt.resumeNode === "implement" ? usageLimitResumeFlags : persistentResumeFlags,
        );
        return stageResults;
      }
      currentNode = currentNode === "solution" ? "tdd" : currentNode === "tdd" ? "implement" : "validate";
    } else if (currentNode === "review") {
      const reviewGate = reviewGateBeforeVerdictEdge(
        specDirectory,
        persistentResumeFlags,
        implementResumeFlagsAfterPreemptedReviewEdge(
          issueReference,
          implementModelIdentifier,
          startingImplementModelIdentifier,
          sameModelRetrySpent,
        ),
      );
      if (reviewGate.haltOutcome !== undefined) {
        pipelineOutcome = reviewGate.haltOutcome;
        return stageResults;
      }
      if (reviewGate.verdict === "APPROVE") {
        currentNode = "merge-request";
      } else {
        if (reviewIterationCount >= maximumReviewIterations) {
          pipelineOutcome = haltPipeline(
            `review still requesting changes after ${maximumReviewIterations} implement iterations`,
            extractMarkerLines(readSpecArtifact(specDirectory, reviewFileName), "VERDICT:"),
            specDirectory,
            "implement",
            `${persistentResumeFlags} --retry-context review.md`,
          );
          return stageResults;
        }
        reviewIterationCount += 1;
        retryContextFileName = reviewFileName;
        if (escalateImplementModel(`review iteration ${reviewIterationCount}`)) return stageResults;
        currentNode = "implement";
      }
    } else if (currentNode === "merge-request") {
      publishAfterMergeRequest(specDirectory, executionDirectory, publishArchivePath, collaborators.forge);
      if (issueReference) {
        publishOrDeferTicketNote(
          issueReference,
          publishTicketOverride,
          executionDirectory,
          specDirectory,
          specDirectoryName,
          collaborators,
        );
      }
      pipelineOutcome = "completed";
      return stageResults;
    }
    }
  } catch (pipelineError) {
    if (pipelineError instanceof RunInterruptedError) {
      pipelineOutcome = interruptedRunOutcome(pipelineError.signal, runStepTracker.currentStep);
      throw pipelineError;
    }
    const errorMessage = pipelineError instanceof Error ? pipelineError.message : String(pipelineError);
    // Start-up failures (a setup command appends its output) keep only the first line;
    // errors after start-up log their full message as before.
    if (runStart === undefined) {
      pipelineOutcome = `error: ${errorMessage.split("\n")[0]}`;
      throw pipelineError;
    }
    const { specDirectory } = runStart;
    if (pipelineError instanceof UsageLimitReachedError) {
      stageResults.push({
        stageName: pipelineError.stageName,
        modelIdentifier: pipelineError.modelIdentifier,
        interactive: false,
        costUsd: pipelineError.partialCostUsd,
        durationMs: 0,
        numTurns: 0,
        resultText: "",
      });
      pipelineOutcome = onlyStages
        ? haltManualStagesOnUsageLimit(pipelineError, onlyStages, specDirectory, persistentResumeFlags)
        : haltPipeline(
            pipelineError.message,
            [usageLimitHaltDetail],
            specDirectory,
            usageLimitResumeNode,
            usageLimitResumeFlags,
          );
      return stageResults;
    }
    pipelineOutcome = `error: ${errorMessage}`;
    throw pipelineError;
  } finally {
    // A signal that landed during synchronous work (a sync child, a query() child killed by
    // the same Ctrl+C) is still pending here; with the listeners removed below it would be
    // lost and the run would log `completed` or a halt. Letting it arrive first records the
    // run as interrupted on every path, returns included.
    await letPendingSignalArrive();
    if (complexityTier !== undefined) {
      const firstTierNote =
        firstComplexityTier !== undefined && firstComplexityTier !== complexityTier ? ` (first ${firstComplexityTier})` : "";
      console.log(
        `\nroute: tier ${complexityTier}${firstTierNote}; escalations: ` +
          `${escalationEvents.length > 0 ? escalationEvents.join(", ") : "none"}`,
      );
    }
    // Written before the listeners go: with none left, a signal takes Node's default exit.
    appendRunLogOnce();
    removeRunInterruptListeners();
  }
}

interface RunStepTracker {
  currentStep: string;
}

interface RunStartContext {
  executionDirectory: string;
  specDirectory: string;
  publishArchivePath: string | undefined;
  taskDescription: string;
}

interface RunStartOptions {
  worktreeEnabled: boolean;
  resumed: boolean;
  issueMarkdown?: string;
  issueExtrasMarkdown?: string;
  resumeRetryContextFileName?: string;
}

// Everything between spec-number assignment and the first stage. Each step names itself in
// the tracker before it runs, so a failure or a signal is recorded against the step it hit.
function startRun(
  requestedTaskDescription: string,
  workingDirectory: string,
  specDirectoryName: string,
  runStartOptions: RunStartOptions,
  runStepTracker: RunStepTracker,
): RunStartContext {
  const { worktreeEnabled, resumed, issueMarkdown, issueExtrasMarkdown, resumeRetryContextFileName } = runStartOptions;
  let executionDirectory = workingDirectory;
  if (worktreeEnabled) {
    runStepTracker.currentStep = "worktree";
    const runWorktree = ensureRunWorktree(workingDirectory, specDirectoryName);
    executionDirectory = runWorktree.worktreePath;
    console.log(
      `worktree: ${runWorktree.worktreePath} (branch ${runBranchName(specDirectoryName)}` +
        `${runWorktree.worktreeAdded ? "" : ", reused"})`,
    );
    if (runWorktree.worktreeAdded) {
      runStepTracker.currentStep = "setup";
      runWorktreeSetupCommands(runWorktree.worktreePath);
    }
  }
  runStepTracker.currentStep = "skills";
  installStageSkillsAnnounced(executionDirectory);
  const publishArchivePath = worktreeEnabled
    ? join(archiveRootForRepository(workingDirectory), specDirectoryName)
    : undefined;

  // Working specs live next to the change they describe, in the run worktree, excluded
  // from the project and versioned in their own repository: they never reach the branch
  // (specs/0017). Removing the worktree removes them; only the summary outlives it.
  runStepTracker.currentStep = "spec folder";
  const specDirectory = specDirectoryPath(executionDirectory, specDirectoryName);
  if (resumed && executionDirectory !== workingDirectory) {
    const legacySpecMigration = migrateLegacySpecLayout(workingDirectory, executionDirectory, specDirectoryName);
    if (legacySpecMigration) console.log(`specs: ${legacySpecMigration} — now at ${specDirectory}`);
  }
  if (resumed) {
    if (!existsSync(specDirectory)) throw new Error(`spec directory not found: ${specDirectory}`);
    if (resumeRetryContextFileName && !existsSync(join(specDirectory, resumeRetryContextFileName))) {
      throw new Error(`--retry-context file not found in the spec directory: ${resumeRetryContextFileName}`);
    }
  }
  ensureSpecRepository(executionDirectory, specDirectory);
  runStepTracker.currentStep = "task";
  const taskDescription = resolveTaskDescription(requestedTaskDescription, specDirectory);
  if (!resumed) {
    if (issueMarkdown) {
      runStepTracker.currentStep = "ticket context";
      writeSpecFile(specDirectory, issueFileName, issueMarkdown);
      if (issueExtrasMarkdown) writeSpecFile(specDirectory, issueExtrasFileName, issueExtrasMarkdown);
    }
    runStepTracker.currentStep = "base commit";
    recordBaseCommit(specDirectory, executionDirectory);
  }
  return { executionDirectory, specDirectory, publishArchivePath, taskDescription };
}

interface TicketSummaryStepInput {
  issueMarkdown: string;
  issueExtrasMarkdown: string | undefined;
  specDirectory: string;
  executionDirectory: string;
}

interface TicketSummaryHalt {
  haltReason: string;
  detailLines: string[];
}

const percentText = (ratio: number): string => `${(ratio * 100).toFixed(1)}%`;

// One model call over issue.md and issue-extras.md as written. A failed summary costs the run
// nothing but the summary: one line, no file, routing on issue.md (AC3). Only an interrupt and a
// usage limit escape, to the run's own catch; only an over-long summary halts here (AC4d).
async function runTicketSummaryStep(
  stepInput: TicketSummaryStepInput,
  askTicketSummary: typeof askTicketSummaryModel,
  ticketContextLog: RunLogTicketContext,
  stageResults: StageRunResult[],
): Promise<TicketSummaryHalt | undefined> {
  const { issueMarkdown, issueExtrasMarkdown, specDirectory, executionDirectory } = stepInput;
  const inputCharacterCount = issueMarkdown.length + (issueExtrasMarkdown?.length ?? 0);
  const summaryStageEntry = (costUsd: number, durationMs: number): StageRunResult => ({
    stageName: ticketSummaryStepName,
    modelIdentifier: ticketSummaryModelIdentifier,
    interactive: false,
    costUsd,
    durationMs,
    numTurns: 1,
    resultText: "",
  });
  const continueWithoutSummary = (failureReason: string): undefined => {
    ticketContextLog.summaryOutcome = "failed";
    console.log(`${ticketSummaryStepName}: ${failureReason} — continuing with issue.md alone`);
    return undefined;
  };
  // A signal listener can write the run-log line while the call is still pending, so the
  // outcome reads "interrupted" until a branch below learns otherwise (AC3b).
  ticketContextLog.summaryOutcome = "interrupted";
  const summaryStartTime = Date.now();
  let summaryAnswer: Awaited<ReturnType<typeof askTicketSummaryModel>>;
  try {
    summaryAnswer = await askTicketSummary(ticketSummaryPrompt(issueMarkdown, issueExtrasMarkdown), executionDirectory);
  } catch (summaryError) {
    rethrowRunInterruption(summaryError, ticketSummaryStepName);
    if (summaryError instanceof UsageLimitReachedError) {
      ticketContextLog.summaryOutcome = "usage-limit";
      throw summaryError;
    }
    // Ctrl+C kills the query() child too, and its death can surface here before the signal
    // listener runs; letting a pending signal arrive first keeps an interrupt from reading
    // as a failed summary the run continues past (AC3b).
    await letPendingSignalArrive();
    stageResults.push(summaryStageEntry(0, Date.now() - summaryStartTime));
    const errorMessage = summaryError instanceof Error ? summaryError.message : String(summaryError);
    return continueWithoutSummary(`call failed (${errorMessage.split("\n")[0]})`);
  }
  stageResults.push({
    ...summaryStageEntry(summaryAnswer.costUsd, summaryAnswer.durationMs),
    endedEarlySubtype: summaryAnswer.endedEarlySubtype,
    tokenUsage: summaryAnswer.tokenUsage,
  });
  if (summaryAnswer.endedEarlySubtype !== undefined) {
    return continueWithoutSummary(`ended early (${summaryAnswer.endedEarlySubtype})`);
  }
  if (summaryAnswer.summaryText.trim() === "") return continueWithoutSummary("empty summary");

  writeSpecFile(specDirectory, ticketSummaryFileName, summaryAnswer.summaryText);
  const summaryRatio = ticketSummaryRatio(summaryAnswer.summaryText, inputCharacterCount);
  ticketContextLog.summaryRatio = summaryRatio;
  if (!ticketSummaryWithinLimit(summaryAnswer.summaryText, inputCharacterCount)) {
    ticketContextLog.summaryOutcome = "over-limit";
    return {
      haltReason:
        `${ticketSummaryFileName} is ${percentText(summaryRatio)} of issue.md and issue-extras.md — ` +
        `over the ${ticketSummaryPercentLimit}% limit`,
      detailLines: [
        `Please trim ${ticketSummaryFileName} to what is important, then resume. The trim is committed as a ` +
          "human edit, and the resume neither resummarizes nor re-checks the limit.",
      ],
    };
  }
  ticketContextLog.summaryOutcome = "written";
  console.log(
    `${ticketSummaryStepName}: ${ticketSummaryFileName} written — ${percentText(summaryRatio)} of issue.md and ` +
      `issue-extras.md ($${summaryAnswer.costUsd.toFixed(4)}, ${(summaryAnswer.durationMs / 1000).toFixed(0)}s)`,
  );
  return undefined;
}

interface RunLogContext {
  runStartedAt: Date;
  repositoryPath: string;
  specDirectoryName: string;
  taskDescription: string;
  complexityTier: ComplexityTier | undefined;
  routingDecision: RoutingDecision | undefined;
  requirementsRoutingDecision: RoutingDecision | undefined;
  ticketContextLog: RunLogTicketContext | null;
  resumedFromNode: PipelineNodeName | undefined;
  manualStages: string[] | undefined;
  escalationEvents: string[];
}

function runLogLineFor(runLogContext: RunLogContext, outcome: string, stageResults: StageRunResult[]): RunLogEntry {
  return {
    schemaVersion: 1,
    runId: randomUUID(),
    startedAt: runLogContext.runStartedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    repositoryPath: runLogContext.repositoryPath,
    specDirectoryName: runLogContext.specDirectoryName,
    taskDescription: runLogContext.taskDescription,
    complexityTier: runLogContext.complexityTier ?? null,
    routing: runLogRatedRouting(runLogContext.routingDecision),
    requirementsRouting: runLogRatedRouting(runLogContext.requirementsRoutingDecision),
    ticketContext: runLogContext.ticketContextLog,
    resumedFromNode: runLogContext.resumedFromNode ?? null,
    manualStages: runLogContext.manualStages ?? null,
    outcome,
    escalations: runLogContext.escalationEvents,
    totalCostUsd: stageResults.reduce((runningTotal, stageResult) => runningTotal + stageResult.costUsd, 0),
    stages: runLogStageEntries(stageResults),
  };
}

export function publishOrDeferTicketNote(
  issueReference: string,
  publishTicketOverride: boolean | undefined,
  executionDirectory: string,
  specDirectory: string,
  specDirectoryName: string,
  collaborators: RunCollaborators = {},
): void {
  let publishTicketDecision = false;
  try {
    publishTicketDecision =
      publishTicketOverride ?? readTrackerConfig(executionDirectory).publishOnMergeRequest ?? false;
  } catch {}
  const manualPublishCommand = `devpipe ticket-note ${issueReference} --spec ${specDirectoryName}`;
  if (!publishTicketDecision) {
    console.log(`ticket: note not published (manual default). Publish with:\n  ${manualPublishCommand}`);
    return;
  }
  try {
    publishMergeRequestTicketNote(
      executionDirectory,
      issueReference,
      specDirectory,
      runBranchName(specDirectoryName),
      collaborators,
    );
  } catch (ticketError) {
    rethrowRunInterruption(ticketError, "ticket note");
    const failureMessage = ticketError instanceof Error ? ticketError.message : String(ticketError);
    console.log(`ticket: publish failed — ${failureMessage}\nPublish manually with:\n  ${manualPublishCommand}`);
  }
}

export async function resolveComplexityTier(
  routerInput: RouterInput,
  workingDirectory: string,
  specDirectory: string,
  stageResults: StageRunResult[],
  pinnedComplexityTier?: ComplexityTier,
  classifyTask: typeof classifyTaskComplexity = classifyTaskComplexity,
): Promise<RoutingDecision> {
  const complexityFilePath = join(specDirectory, complexityFileName);
  // The pin beats a recorded complexity.md, or a stale file in a resumed spec folder
  // would silently defeat it; complexity.md is rewritten so the folder tells the truth.
  if (pinnedComplexityTier !== undefined) {
    const pinnedDecision: RoutingDecision = {
      complexityTier: pinnedComplexityTier,
      source: "pinned",
      givenContextLevel: null,
      ratedFileName: null,
      selfReport: null,
    };
    writeSpecFile(specDirectory, complexityFileName, complexityRecordText(pinnedDecision));
    console.log(`route: ${pinnedComplexityTier} (pinned)`);
    return pinnedDecision;
  }
  if (existsSync(complexityFilePath)) {
    const recordedTier = parseComplexityTier(readFileSync(complexityFilePath, "utf8"));
    console.log(`route: ${recordedTier} (from complexity.md)`);
    return { complexityTier: recordedTier, source: "recorded", givenContextLevel: null, ratedFileName: null, selfReport: null };
  }
  const classification = await classifyTask(routerInput, workingDirectory);
  const routedDecision: RoutingDecision = {
    complexityTier: classification.complexityTier,
    source: "routed",
    givenContextLevel: routerInput.givenContextLevel,
    ratedFileName: routerInput.ratedFileName ?? null,
    selfReport: classification.selfReport ?? {
      judgedContextLevel: null,
      contextSufficiency: null,
      contextWhy: null,
    },
  };
  writeSpecFile(specDirectory, complexityFileName, complexityRecordText(routedDecision));
  stageResults.push({
    stageName: "route",
    modelIdentifier: routerModelIdentifier,
    interactive: false,
    costUsd: classification.costUsd,
    durationMs: classification.durationMs,
    numTurns: 1,
    resultText: classification.complexityTier,
  });
  const judgedContextLevel = routedDecision.selfReport?.judgedContextLevel;
  console.log(
    `route: ${classification.complexityTier} (router $${classification.costUsd.toFixed(4)}, ` +
      `${(classification.durationMs / 1000).toFixed(0)}s; context level ${routerInput.givenContextLevel} given, ` +
      `${judgedContextLevel ?? "unreported"} judged)`,
  );
  return routedDecision;
}

interface RequirementsRoutingHalt {
  haltReason: string;
  detailLines: string[];
  // Added to the printed resume command: the held tier's approval.
  extraResumeFlags: string;
}

type RequirementsRouting =
  | { routing: "applied" | "held"; decision: RoutingDecision }
  | { routing: "failed"; haltReason: string };

// The record is the idempotence check (AC13): a second rating applied or held, or a pin, means
// no call; so does a hand-edited complexity.md (AC12), whose tier binds as written.
function requirementsRoutingState(specDirectory: string, pinnedThisRun: boolean): "due" | "settled" | "hand-edited" {
  if (pinnedThisRun || !existsSync(join(specDirectory, requirementsFileName))) return "settled";
  const complexityRecord = readSpecArtifact(specDirectory, complexityFileName);
  if (complexityRecord === "" || complexityRecordSettlesRouting(complexityRecord)) return "settled";
  return specFileEditedSinceCodeWrote(specDirectory, complexityFileName) ? "hand-edited" : "due";
}

function applyApprovedRouteTier(specDirectory: string, approvedTier: ComplexityTier): void {
  const complexityRecord = readSpecArtifact(specDirectory, complexityFileName);
  const heldTier = heldSecondRatingTier(complexityRecord);
  if (heldTier === undefined) {
    throw new Error(
      `--route-tier answers a held second rating, and ${join(specDirectory, complexityFileName)} holds none: ` +
        "resume without --route-tier, or set the tier on line 1 of complexity.md",
    );
  }
  writeSpecFile(specDirectory, complexityFileName, approvedRouteTierRecordText(complexityRecord, approvedTier));
  console.log(`route: ${approvedTier} approved with --route-tier (second rating ${heldTier} was held)`);
}

// Strict where the first pass is lenient (AC17a): a failed call or an answer without one valid
// COMPLEXITY line is a halt, never a fallback tier. An interrupt and a usage limit escape to
// the run's own catch; every other outcome is a paid call and gets its stage entry.
export async function resolveRequirementsTier(
  specDirectory: string,
  workingDirectory: string,
  firstTier: ComplexityTier,
  stageResults: StageRunResult[],
  classifyRequirements: typeof classifyRequirementsComplexity = classifyRequirementsComplexity,
): Promise<RequirementsRouting> {
  const routerInput = requirementsRouterInput(readSpecArtifact(specDirectory, requirementsFileName), firstTier);
  const routerStartTime = Date.now();
  const routeStageEntry = (costUsd: number, durationMs: number, resultText: string): StageRunResult => ({
    stageName: requirementsRoutingStepName,
    modelIdentifier: routerModelIdentifier,
    interactive: false,
    costUsd,
    durationMs,
    numTurns: 1,
    resultText,
  });
  let classification: Awaited<ReturnType<typeof classifyRequirementsComplexity>>;
  try {
    classification = await classifyRequirements(routerInput, workingDirectory);
  } catch (routerError) {
    rethrowRunInterruption(routerError, requirementsRoutingStepName);
    if (routerError instanceof UsageLimitReachedError) throw routerError;
    await letPendingSignalArrive();
    stageResults.push(routeStageEntry(0, Date.now() - routerStartTime, ""));
    const errorMessage = routerError instanceof Error ? routerError.message : String(routerError);
    return { routing: "failed", haltReason: `second routing pass failed (${errorMessage.split("\n")[0]})` };
  }
  const secondTier = classification.complexityTier;
  stageResults.push(routeStageEntry(classification.costUsd, classification.durationMs, secondTier ?? ""));
  if (secondTier === null) {
    return { routing: "failed", haltReason: "second routing pass answered without one valid COMPLEXITY line" };
  }
  const decision: RoutingDecision = {
    complexityTier: secondTier,
    source: "routed",
    givenContextLevel: routerInput.givenContextLevel,
    ratedFileName: routerInput.ratedFileName,
    selfReport: classification.selfReport ?? { judgedContextLevel: null, contextSufficiency: null, contextWhy: null },
  };
  const held = Math.abs(complexityTierRungDistance(firstTier, secondTier)) >= 2;
  writeSpecFile(
    specDirectory,
    complexityFileName,
    twoRatingRecordText(decision, readSpecArtifact(specDirectory, complexityFileName), held ? firstTier : undefined),
  );
  console.log(
    `route (second pass, requirements.md): ${secondTier} (router $${classification.costUsd.toFixed(4)}, ` +
      `${(classification.durationMs / 1000).toFixed(0)}s; context level 3 given, ` +
      `${decision.selfReport?.judgedContextLevel ?? "unreported"} judged; first ${firstTier}` +
      `${held ? " — held: two rungs" : ""})`,
  );
  return { routing: held ? "held" : "applied", decision };
}

async function runManualStageSequence(
  taskDescription: string,
  stageLocation: StageLocation,
  onlyStages: string[],
  currentComplexityTier: () => ComplexityTier,
  routeOnRequirements: (resumeFlags: string, resumeTarget: string) => Promise<RequirementsRoutingHalt | undefined>,
  interactiveEnabled: boolean,
  stageResults: StageRunResult[],
  persistentResumeFlags: string,
  publishArchivePath: string | undefined,
  runStepTracker: RunStepTracker,
  forge: Forge | undefined,
): Promise<string> {
  const { specDirectory, workingDirectory } = stageLocation;
  const requestedStageNames = pipelineStages
    .map((stageDefinition) => stageDefinition.stageName)
    .filter((stageName) => onlyStages.includes(stageName));
  for (const stageDefinition of pipelineStages) {
    if (!onlyStages.includes(stageDefinition.stageName)) continue;
    runStepTracker.currentStep = stageDefinition.stageName;
    const complexityTier = currentComplexityTier();
    if (stageSkippedAtTier(stageDefinition.stageName, complexityTier)) {
      announceTrivialTierSkip(stageDefinition.stageName, specDirectory);
      continue;
    }
    const nodeEntryHalt =
      stageDefinition.stageName === "tdd"
        ? tddEntryHaltDecision(workingDirectory, specDirectory)
        : stageDefinition.stageName === "implement"
          ? implementEntryHaltDecision(workingDirectory, specDirectory)
          : undefined;
    if (nodeEntryHalt) {
      return haltPipeline(nodeEntryHalt.haltReason, nodeEntryHalt.detailLines, specDirectory, nodeEntryHalt.resumeNode, persistentResumeFlags);
    }
    const runInteractively = stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stageOutputHalt = await runAgentNode(
      stageDefinition.stageName as PipelineNodeName,
      modelForStageAtTier(stageDefinition.stageName, complexityTier),
      stageSessionPrompt(stageDefinition, specDirectory, taskDescription, workingDirectory, runInteractively),
      stageLocation,
      stageResults,
      runInteractively,
      {
        currentIndex: requestedStageNames.indexOf(stageDefinition.stageName),
        totalNodes: requestedStageNames.length,
      },
    );
    if (stageOutputHalt) {
      return haltPipeline(
        stageOutputHalt,
        [],
        specDirectory,
        stageDefinition.stageName as PipelineNodeName,
        persistentResumeFlags,
      );
    }

    // The NEEDS-WEB edge of the full pipeline, one round: web-research answers, then the
    // emitting stage folds the answers in. A list that names web-research runs it as listed.
    if (
      (stageDefinition.stageName === "plan" || stageDefinition.stageName === "research") &&
      !onlyStages.includes("web-research") &&
      stageDefinition.buildRetryPrompt
    ) {
      const needsWebQuestions = extractUnresolvedMarkerLines(
        readSpecArtifact(specDirectory, stageDefinition.outputArtifact),
        "NEEDS-WEB:",
      );
      if (needsWebQuestions.length > 0) {
        runStepTracker.currentStep = "web-research";
        const webResearchOutputHalt =
          (await runAgentNode(
            "web-research",
            modelForStageAtTier("web-research", complexityTier),
            stageDefinitionByName("web-research").buildPrompt(specDirectory, needsWebQuestions.join("\n")),
            stageLocation,
            stageResults,
          )) ??
          (await runAgentNode(
            stageDefinition.stageName as PipelineNodeName,
            modelForStageAtTier(stageDefinition.stageName, complexityTier),
            stageDefinition.buildRetryPrompt(specDirectory, webResearchFileName),
            stageLocation,
            stageResults,
          ));
        if (webResearchOutputHalt) {
          return haltPipeline(
            webResearchOutputHalt,
            [],
            specDirectory,
            stageDefinition.stageName as PipelineNodeName,
            persistentResumeFlags,
          );
        }
      }
    }

    if (stageDefinition.stageName === "plan") {
      const openQuestionLines = formatUnresolvedMarkerLines(requirementsFileName, readSpecArtifact(specDirectory, requirementsFileName), "OPEN:");
      if (openQuestionLines.length > 0) {
        return haltPipeline("open questions in requirements.md", openQuestionLines, specDirectory, "research", persistentResumeFlags);
      }
      // AC3b: a list holding plan and a later stage rates twice; plan alone rates once.
      const stagesAfterPlan = requestedStageNames.slice(requestedStageNames.indexOf("plan") + 1);
      if (stagesAfterPlan.length > 0) {
        const resumeTarget = `--stages ${stagesAfterPlan.join(",")}`;
        const requirementsHalt = await routeOnRequirements(persistentResumeFlags, resumeTarget);
        if (requirementsHalt) {
          return haltWithResumeCommand(
            requirementsHalt.haltReason,
            requirementsHalt.detailLines,
            specDirectory,
            resumeCommand(specDirectory, `${persistentResumeFlags}${requirementsHalt.extraResumeFlags}`, resumeTarget),
          );
        }
      }
    }
    const nodeExitHalt =
      stageDefinition.stageName === "solution"
        ? solutionGateHaltDecision(specDirectory)
        : stageDefinition.stageName === "tdd"
          ? tddExitHaltDecision(workingDirectory, specDirectory)
          : stageDefinition.stageName === "implement"
            ? implementExitHaltDecision(specDirectory)
            : undefined;
    if (nodeExitHalt) {
      return haltPipeline(nodeExitHalt.haltReason, nodeExitHalt.detailLines, specDirectory, nodeExitHalt.resumeNode, persistentResumeFlags);
    }
    // A hand-picked stage list picks stages, not gates: implement is still followed by the
    // validate code gate, and a review without a verdict never reaches merge-request.
    if (stageDefinition.stageName === "implement") {
      runStepTracker.currentStep = "validate";
      console.log(formatStageBanner("validate", "code gate", "code"));
      const validationOutcome = runValidationNode(workingDirectory, recordedBaseCommitSha(specDirectory));
      if (!validationOutcome.passed) {
        writeSpecFile(specDirectory, validationFileName, `# Validation failures\n\n${validationOutcome.failureReport}\n`);
        return haltPipeline(
          "validation failed",
          [validationOutcome.failureReport],
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context validation.md`,
        );
      }
    }
    if (stageDefinition.stageName === "review") {
      const reviewGate = reviewGateBeforeVerdictEdge(specDirectory, persistentResumeFlags);
      if (reviewGate.haltOutcome !== undefined) return reviewGate.haltOutcome;
      if (reviewGate.verdict === "REQUEST_CHANGES") {
        return haltPipeline(
          "review requested changes",
          [],
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context review.md`,
        );
      }
    }
  }
  if (onlyStages.includes("merge-request")) publishAfterMergeRequest(specDirectory, workingDirectory, publishArchivePath, forge);
  return "completed (manual stages)";
}
