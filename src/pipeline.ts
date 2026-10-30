import { query } from "@anthropic-ai/claude-agent-sdk";
import { execFileSync, execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { pipelineStages, stageToolSet, type PipelineStageDefinition } from "./stages.js";
import { buildStageHooks } from "./hooks.js";
import { installStageSkillsAnnounced } from "./stageSkills.js";
import { formatStageBanner, formatStageDone, paint, StageProgress, type StagePosition } from "./terminal.js";
import { claudeExecutableOptions, UsageLimitReachedError, UsageLimitWatcher } from "./claudeCli.js";
import {
  classifyTaskComplexity,
  modelForStageAtTier,
  resolveEscalationStep,
  parseComplexityTier,
  routerModelIdentifier,
  stageEffortLevel,
  type ComplexityTier,
} from "./router.js";
import { runInteractiveStage } from "./interactive.js";
import { publishMergeRequest, publishOutcomeMarkdown } from "./publish.js";
import { finalizeKnowledgeBundle } from "./knowledgeBundle.js";
import {
  collectHumanSpecEdits,
  ensureSpecRepository,
  humanEditNotice,
  migrateLegacySpecLayout,
  specDirectoryPath,
  writeSpecFile,
} from "./specRepository.js";
import { appendRunLogEntry } from "./runLog.js";
import { publishMergeRequestTicketNote, readTrackerConfig } from "./tracker.js";
import {
  ensureRunWorktree,
  archivedRunNumbers,
  existingRunBranchNumbers,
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
}

export type PipelineNodeName =
  | "plan"
  | "research"
  | "web-research"
  | "solution"
  | "implement"
  | "validate"
  | "review"
  | "merge-request";

export const pipelineNodeNames: PipelineNodeName[] = [
  "plan",
  "research",
  "solution",
  "implement",
  "validate",
  "review",
  "merge-request",
];

const maximumValidationRetries = 2;
const maximumReviewIterations = 2;

function markerLinePattern(marker: string): RegExp {
  const markerWord = marker.endsWith(":") ? marker.slice(0, -1) : marker;
  return new RegExp(`^${markerWord}(?:-\\d+)?:`);
}

const decidedLinePattern = markerLinePattern("DECIDED:");

export function extractMarkerLines(documentText: string, marker: string): string[] {
  const linePattern = markerLinePattern(marker);
  return documentText.split("\n").filter((line) => linePattern.test(line.trimStart()));
}

// An OPEN: (or NEEDS-WEB:) marker counts as resolved when its question block
// is answered by a DECIDED: line — answering directly under the question is
// the resolution convention taught by the spec-authoring skill. Questions may
// wrap across lines: the block extends through continuation lines until a
// blank line, heading, or another marker, and the DECIDED: must be the block's
// terminator or the first content after its trailing blank gap. A DECIDED:
// anywhere else in the document does not clear the gate.
export function extractUnresolvedMarkerLines(documentText: string, marker: string): string[] {
  const linePattern = markerLinePattern(marker);
  const documentLines = documentText.split("\n");
  const unresolvedQuestions: string[] = [];
  for (let lineIndex = 0; lineIndex < documentLines.length; lineIndex += 1) {
    if (!linePattern.test(documentLines[lineIndex].trimStart())) continue;
    let scanIndex = lineIndex + 1;
    while (
      scanIndex < documentLines.length &&
      documentLines[scanIndex].trim() !== "" &&
      !documentLines[scanIndex].trimStart().startsWith("#") &&
      !linePattern.test(documentLines[scanIndex].trimStart()) &&
      !decidedLinePattern.test(documentLines[scanIndex].trimStart())
    ) {
      scanIndex += 1;
    }
    while (scanIndex < documentLines.length && documentLines[scanIndex].trim() === "") {
      scanIndex += 1;
    }
    const resolvedByDecidedLine =
      scanIndex < documentLines.length && decidedLinePattern.test(documentLines[scanIndex].trimStart());
    if (!resolvedByDecidedLine) unresolvedQuestions.push(documentLines[lineIndex].trim());
  }
  return unresolvedQuestions;
}

// Only a line that starts with the marker counts — leading markdown decoration
// tolerated — so a review quoting a verdict inside a finding cannot flip the gate.
// REQUEST_CHANGES wins when both appear.
const verdictLinePattern = /^[\s*_#>`-]*VERDICT(?:-\d+)?:\s*(APPROVE|REQUEST_CHANGES)\b/i;

export function reviewVerdict(reviewDocument: string): "APPROVE" | "REQUEST_CHANGES" | "MISSING" {
  const verdicts = reviewDocument
    .split("\n")
    .map((line) => verdictLinePattern.exec(line)?.[1]?.toUpperCase())
    .filter((verdict): verdict is string => verdict !== undefined);
  if (verdicts.includes("REQUEST_CHANGES")) return "REQUEST_CHANGES";
  if (verdicts.includes("APPROVE")) return "APPROVE";
  return "MISSING";
}

const baseCommitFileName = "base-commit.md";

export function parseBaseCommitSha(documentText: string): string | undefined {
  const shaCandidate = extractMarkerLines(documentText, "BASE-COMMIT:")[0]?.replace(/^\s*BASE-COMMIT:\s*/, "").trim();
  return shaCandidate && /^[0-9a-f]{7,40}$/i.test(shaCandidate) ? shaCandidate : undefined;
}

// The run's base is a commit recorded in the spec folder, not a repository tag: tags
// are shared by every worktree of a repository, so a tag would be clobbered by the next
// concurrent run and the reviewer would diff against a stranger's start.
function recordBaseCommit(specDirectory: string, executionDirectory: string): void {
  const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: executionDirectory }).toString().trim();
  writeSpecFile(specDirectory, baseCommitFileName, `BASE-COMMIT: ${headSha}\n`);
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
    writeSpecFile(specDirectory, baseCommitFileName, `BASE-COMMIT: ${legacyTagSha}\n`);
    return legacyTagSha;
  } catch {
    throw new Error(
      `base commit unknown: write ${join(specDirectory, baseCommitFileName)} with ` +
        `'BASE-COMMIT: <sha>' (the commit the run started from)`,
    );
  }
}

function defaultStagePrompt(
  stageDefinition: PipelineStageDefinition,
  specDirectory: string,
  taskDescription: string,
  executionDirectory: string,
): string {
  const baseCommitSha =
    stageDefinition.stageName === "review" ? readBaseCommitSha(specDirectory, executionDirectory) : undefined;
  return stageDefinition.buildPrompt(specDirectory, taskDescription, baseCommitSha);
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
  const specsRoot = join(workingDirectory, "specs");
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

function readValidationCommands(workingDirectory: string): string[] {
  const configPath = join(workingDirectory, ".devpipe.json");
  if (!existsSync(configPath)) return [];
  try {
    const parsedConfig = JSON.parse(readFileSync(configPath, "utf8"));
    return Array.isArray(parsedConfig.validationCommands) ? parsedConfig.validationCommands : [];
  } catch {
    console.log("validate: .devpipe.json is not valid JSON — skipping validation");
    return [];
  }
}

interface ValidationOutcome {
  passed: boolean;
  failureReport: string;
}

function runValidationNode(workingDirectory: string): ValidationOutcome {
  const validationCommands = readValidationCommands(workingDirectory);
  if (validationCommands.length === 0) {
    console.log("validate: no validationCommands in .devpipe.json — skipping");
    return { passed: true, failureReport: "" };
  }
  const failureReports: string[] = [];
  for (const validationCommand of validationCommands) {
    try {
      execSync(validationCommand, { cwd: workingDirectory, stdio: "pipe" });
      console.log(`${paint("✓", "green", "bold")} ${paint(`validate pass — ${validationCommand}`, "green")}`);
    } catch (validationError) {
      const executionError = validationError as { stdout?: Buffer; stderr?: Buffer };
      const combinedOutput = `${executionError.stdout ?? ""}\n${executionError.stderr ?? ""}`;
      const outputTail = combinedOutput.split("\n").slice(-50).join("\n");
      failureReports.push(`FAILED: ${validationCommand}\n${outputTail}`);
      console.log(`${paint("✗", "red", "bold")} ${paint(`validate FAIL — ${validationCommand}`, "red")}`);
    }
  }
  return { passed: failureReports.length === 0, failureReport: failureReports.join("\n\n") };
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
        // A capped or errored stage still falls through to its gate, which reads the
        // artifact it managed to write; the notice says why that gate may now halt.
        if (message.subtype !== "success") {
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
  };
}

function stageRunsInteractively(stageDefinition: PipelineStageDefinition, interactiveEnabled: boolean): boolean {
  return interactiveEnabled && stageDefinition.interactive === true && process.stdin.isTTY === true;
}

// The issue reference is recovered from issue.md rather than threaded through every
// caller: the manual --stages path has no other record of it.
function issueReferenceFromSpec(specDirectory: string): string | undefined {
  return /^# (?:Issue|Ticket) (\S+)/.exec(readSpecArtifact(specDirectory, "issue.md"))?.[1];
}

// Runs after the merge-request stage has written the summary (committed by the checkpoint
// hook) and merge-request.md: the summary's provenance frontmatter and the specs index are
// stamped by code, then push and MR creation follow — deterministic, never agent actions.
function publishAfterMergeRequest(specDirectory: string, executionDirectory: string): void {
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
      : publishMergeRequest(executionDirectory, currentBranchName, join(specDirectory, "merge-request.md"));
  console.log(
    !publishOutcome.published
      ? `publish: push skipped — ${publishOutcome.skipReason}`
      : publishOutcome.mergeRequestUrl
        ? `publish: pushed ${publishOutcome.branchName}; MR ${publishOutcome.mergeRequestUrl}`
        : `publish: pushed ${publishOutcome.branchName}; MR not opened — ${publishOutcome.mergeRequestSkipReason}`,
  );
  writeSpecFile(specDirectory, "publish.md", publishOutcomeMarkdown(publishOutcome));
}

async function runAgentNode(
  nodeName: PipelineNodeName,
  modelIdentifier: string,
  stagePrompt: string,
  specDirectory: string,
  workingDirectory: string,
  stageResults: StageRunResult[],
  interactive = false,
  stagePosition?: StagePosition,
): Promise<void> {
  const stageDefinition = stageDefinitionByName(nodeName);
  console.log(formatStageBanner(stageDefinition.stageName, modelIdentifier, interactive ? "ai+human" : "ai", stagePosition));
  const humanSpecEdits = collectHumanSpecEdits(specDirectory);
  if (humanSpecEdits) {
    console.log(`${paint("you", "green", "bold")} ${paint(`edited ${humanSpecEdits.changedFiles.join(", ")}`, "green")}`);
  }
  const promptWithHumanEdits = humanSpecEdits ? humanEditNotice(humanSpecEdits, specDirectory) + stagePrompt : stagePrompt;
  const stageResult = interactive
    ? await runInteractiveStage(stageDefinition, modelIdentifier, promptWithHumanEdits, specDirectory, workingDirectory)
    : await runStage(stageDefinition, modelIdentifier, promptWithHumanEdits, specDirectory, workingDirectory);
  stageResults.push(stageResult);
  console.log(formatStageDone(stageResult.stageName, stageResult.costUsd, stageResult.numTurns, stageResult.durationMs));
}

function haltPipeline(
  haltReason: string,
  detailLines: string[],
  taskDescription: string,
  specDirectory: string,
  resumeNode: PipelineNodeName,
  resumeFlags = "",
): string {
  console.log(`\n${paint(`■ HALT: ${haltReason}`, "yellow", "bold")}`);
  for (const detailLine of detailLines) console.log(detailLine);
  console.log(
    `\nResolve in ${specDirectory}, then resume with:\n` +
      `  devpipe "${taskDescription}"${resumeFlags} --spec ${basename(specDirectory)} --from ${resumeNode}`,
  );
  return `halt: ${haltReason}`;
}

const usageLimitHaltDetail =
  "Resuming re-runs the halted stage from its start; any partial edits it made stay in place.";

function haltManualStagesOnUsageLimit(
  usageLimitError: UsageLimitReachedError,
  onlyStages: string[],
  taskDescription: string,
  specDirectory: string,
  persistentResumeFlags: string,
): string {
  // The router is not a pipeline stage: its index is -1, so every requested stage remains.
  const haltedStageIndex = pipelineStages.findIndex(
    (stageDefinition) => stageDefinition.stageName === usageLimitError.stageName,
  );
  const remainingStages = pipelineStages
    .filter((stageDefinition, stageIndex) => stageIndex >= haltedStageIndex && onlyStages.includes(stageDefinition.stageName))
    .map((stageDefinition) => stageDefinition.stageName);
  console.log(`\n${paint(`■ HALT: ${usageLimitError.message}`, "yellow", "bold")}\n${usageLimitHaltDetail}`);
  console.log(
    `\nResume with:\n  devpipe "${taskDescription}"${persistentResumeFlags} ` +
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
  issueReference?: string;
  publishTicketOverride?: boolean;
  implementModelOverride?: string;
  retryContextFileName?: string;
}

export async function runPipeline(
  taskDescription: string,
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
    issueReference,
    publishTicketOverride,
    implementModelOverride,
    retryContextFileName: resumeRetryContextFileName,
  } = runOptions;
  const specDirectoryName = resumeSpecDirectoryName ?? nextSpecDirectoryName(workingDirectory, taskDescription);

  let executionDirectory = workingDirectory;
  if (worktreeEnabled) {
    const runWorktree = ensureRunWorktree(workingDirectory, specDirectoryName);
    executionDirectory = runWorktree.worktreePath;
    console.log(
      `worktree: ${runWorktree.worktreePath} (branch ${runBranchName(specDirectoryName)}` +
        `${runWorktree.worktreeAdded ? "" : ", reused"})`,
    );
    if (runWorktree.worktreeAdded) runWorktreeSetupCommands(runWorktree.worktreePath);
  }
  installStageSkillsAnnounced(executionDirectory);

  // Working specs live next to the change they describe, in the run worktree, excluded
  // from the project and versioned in their own repository: they never reach the branch
  // (specs/0017). Removing the worktree removes them; only the summary outlives it.
  const specDirectory = specDirectoryPath(executionDirectory, specDirectoryName);
  if (resumeSpecDirectoryName && executionDirectory !== workingDirectory) {
    const legacySpecMigration = migrateLegacySpecLayout(workingDirectory, executionDirectory, specDirectoryName);
    if (legacySpecMigration) console.log(`specs: ${legacySpecMigration} — now at ${specDirectory}`);
  }
  if (resumeSpecDirectoryName) {
    if (!existsSync(specDirectory)) throw new Error(`spec directory not found: ${specDirectory}`);
    if (resumeRetryContextFileName && !existsSync(join(specDirectory, resumeRetryContextFileName))) {
      throw new Error(`--retry-context file not found in the spec directory: ${resumeRetryContextFileName}`);
    }
  }
  ensureSpecRepository(executionDirectory, specDirectory);
  if (!resumeSpecDirectoryName) {
    if (issueMarkdown) writeSpecFile(specDirectory, "issue.md", issueMarkdown);
    recordBaseCommit(specDirectory, executionDirectory);
  }

  const runStartedAt = new Date();
  // Threaded into every halt's printed resume command: flags that must survive
  // a halt/resume cycle or the resumed run silently loses the issue link or
  // reverts implement to the routed model. The escalation-approval halt uses
  // issueResumeFlags alone so its fresh --implement-model is the only one.
  const issueResumeFlags = issueReference ? ` --issue ${issueReference}` : "";
  const persistentResumeFlags =
    issueResumeFlags +
    (implementModelOverride ? ` --implement-model ${implementModelOverride}` : "");
  const stageResults: StageRunResult[] = [];
  const escalationEvents: string[] = [];
  let complexityTier: ComplexityTier | undefined;
  let pipelineOutcome = "error: unknown";
  // Where a usage-limit halt resumes: the node whose session hit the limit,
  // with the flags that reproduce its exact attempt (model, retry context).
  let usageLimitResumeNode: PipelineNodeName = startNode ?? "plan";
  let usageLimitResumeFlags = persistentResumeFlags;

  try {
    complexityTier = await resolveComplexityTier(
      taskDescription,
      executionDirectory,
      specDirectory,
      stageResults,
    );

    if (onlyStages) {
      pipelineOutcome = await runManualStageSequence(
        taskDescription,
        executionDirectory,
        specDirectory,
        onlyStages,
        complexityTier,
        interactiveEnabled,
        stageResults,
        persistentResumeFlags,
      );
      return stageResults;
    }

    let currentNode: PipelineNodeName = startNode ?? "plan";
    let validationRetryCount = 0;
    let reviewIterationCount = 0;
    let retryContextFileName: string | undefined = resumeRetryContextFileName;
    const webResearchCompletedStages = new Set<PipelineNodeName>();
    const startingImplementModelIdentifier =
      implementModelOverride ?? modelForStageAtTier("implement", complexityTier);
    let implementModelIdentifier = startingImplementModelIdentifier;
    if (implementModelOverride) console.log(`route: implement model override — ${implementModelOverride}`);

    // Returns true when the run halted for escalation approval; the caller
    // must stop the transition loop. An "at-top" decision retries on the same
    // model — the retry caps still bound the number of attempts.
    const escalateImplementModel = (retryReason: string): boolean => {
      const escalationStep = resolveEscalationStep(implementModelIdentifier, startingImplementModelIdentifier);
      if (escalationStep.decision === "approval-required") {
        const retryContextResumeFlag = retryContextFileName ? ` --retry-context ${retryContextFileName}` : "";
        pipelineOutcome = haltPipeline(
          `escalating implement to ${escalationStep.nextModelIdentifier} requires permission (${retryReason})`,
          [
            `Auto-escalation is capped at one rung above the starting model (${startingImplementModelIdentifier}) and never enters fable on its own.`,
            `The resume command below approves the escalation. To decline it: set --implement-model ${implementModelIdentifier} to retry the current model, drop the flag to fall back to the routed model, or fix the failure by hand in the worktree and resume --from validate.`,
          ],
          taskDescription,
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
    if (currentNode === "solution" && complexityTier === "trivial") {
      const solutionFilePath = join(specDirectory, "solution.md");
      if (!existsSync(solutionFilePath)) {
        writeSpecFile(specDirectory, "solution.md", "# Solution\n\nDECIDED: solution status-quo — trivial tier auto-select\n");
      }
      console.log(`\n${paint("━━ solution", "cyan")} ${paint("skipped: trivial tier — status-quo auto-selected", "dim")}`);
      currentNode = "implement";
      continue;
    }

    if (currentNode === "validate") {
      console.log(
        formatStageBanner("validate", "code gate", "code", {
          currentIndex: pipelineNodeNames.indexOf("validate"),
          totalNodes: pipelineNodeNames.length,
        }),
      );
      const validationOutcome = runValidationNode(executionDirectory);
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
          "validation.md",
          `# Validation failures (final attempt)\n\n${validationOutcome.failureReport}\n`,
        );
        pipelineOutcome = haltPipeline(
          `validation still failing after ${maximumValidationRetries} retries`,
          [validationOutcome.failureReport],
          taskDescription,
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context validation.md`,
        );
        return stageResults;
      }
      validationRetryCount += 1;
      writeSpecFile(
        specDirectory,
        "validation.md",
        `# Validation failures (attempt ${validationRetryCount})\n\n${validationOutcome.failureReport}\n`,
      );
      retryContextFileName = "validation.md";
      if (escalateImplementModel(`validation retry ${validationRetryCount}`)) return stageResults;
      currentNode = "implement";
      continue;
    }

    const stageDefinition = stageDefinitionByName(currentNode);
    const runInteractively = retryContextFileName === undefined && stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stagePrompt =
      retryContextFileName && stageDefinition.buildRetryPrompt
        ? stageDefinition.buildRetryPrompt(specDirectory, retryContextFileName)
        : runInteractively && stageDefinition.buildInteractivePrompt
          ? stageDefinition.buildInteractivePrompt(specDirectory, taskDescription)
          : defaultStagePrompt(stageDefinition, specDirectory, taskDescription, executionDirectory);
    usageLimitResumeNode = currentNode;
    usageLimitResumeFlags =
      currentNode === "implement"
        ? `${issueResumeFlags}${retryContextFileName ? ` --retry-context ${retryContextFileName}` : ""}` +
          ` --implement-model ${implementModelIdentifier}`
        : persistentResumeFlags;
    retryContextFileName = undefined;

    const nodeModelIdentifier =
      currentNode === "implement" ? implementModelIdentifier : modelForStageAtTier(currentNode, complexityTier);
    await runAgentNode(
      currentNode,
      nodeModelIdentifier,
      stagePrompt,
      specDirectory,
      executionDirectory,
      stageResults,
      runInteractively,
      { currentIndex: pipelineNodeNames.indexOf(currentNode), totalNodes: pipelineNodeNames.length },
    );

    if (currentNode === "plan" || currentNode === "research") {
      const emittedArtifactFileName = currentNode === "plan" ? "requirements.md" : "research.md";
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
          const webResearchStage = stageDefinitionByName("web-research");
          await runAgentNode(
            "web-research",
            modelForStageAtTier("web-research", complexityTier),
            webResearchStage.buildPrompt(specDirectory, needsWebQuestions.join("\n")),
            specDirectory,
            executionDirectory,
            stageResults,
          );
          retryContextFileName = "web-research.md";
          continue;
        }
      }
    }

    if (currentNode === "plan") {
      const openQuestionLines = extractUnresolvedMarkerLines(readSpecArtifact(specDirectory, "requirements.md"), "OPEN:");
      if (openQuestionLines.length > 0) {
        pipelineOutcome = haltPipeline(
          "open questions in requirements.md",
          openQuestionLines,
          taskDescription,
          specDirectory,
          "research",
          persistentResumeFlags,
        );
        return stageResults;
      }
      currentNode = "research";
    } else if (currentNode === "research") {
      currentNode = "solution";
    } else if (currentNode === "solution") {
      const solutionDocument = readSpecArtifact(specDirectory, "solution.md");
      const openSolutionLines = extractUnresolvedMarkerLines(solutionDocument, "OPEN:");
      if (openSolutionLines.length > 0) {
        pipelineOutcome = haltPipeline(
          "open questions in solution.md",
          openSolutionLines,
          taskDescription,
          specDirectory,
          "implement",
          persistentResumeFlags,
        );
        return stageResults;
      }
      const solutionDecided = extractMarkerLines(solutionDocument, "DECIDED:").some((decidedLine) =>
        decidedLine.toLowerCase().includes("solution"),
      );
      if (!solutionDecided) {
        pipelineOutcome = haltPipeline(
          "solution.md has no DECIDED: solution line",
          [],
          taskDescription,
          specDirectory,
          "solution",
          persistentResumeFlags,
        );
        return stageResults;
      }
      currentNode = "implement";
    } else if (currentNode === "implement") {
      currentNode = "validate";
    } else if (currentNode === "review") {
      const verdict = reviewVerdict(readSpecArtifact(specDirectory, "review.md"));
      if (verdict === "APPROVE") {
        currentNode = "merge-request";
      } else if (verdict === "REQUEST_CHANGES") {
        if (reviewIterationCount >= maximumReviewIterations) {
          pipelineOutcome = haltPipeline(
            `review still requesting changes after ${maximumReviewIterations} implement iterations`,
            extractMarkerLines(readSpecArtifact(specDirectory, "review.md"), "VERDICT:"),
            taskDescription,
            specDirectory,
            "implement",
            `${persistentResumeFlags} --retry-context review.md`,
          );
          return stageResults;
        }
        reviewIterationCount += 1;
        retryContextFileName = "review.md";
        if (escalateImplementModel(`review iteration ${reviewIterationCount}`)) return stageResults;
        currentNode = "implement";
      } else {
        pipelineOutcome = haltPipeline(
          "review.md has no VERDICT line",
          [],
          taskDescription,
          specDirectory,
          "review",
          persistentResumeFlags,
        );
        return stageResults;
      }
    } else if (currentNode === "merge-request") {
      publishAfterMergeRequest(specDirectory, executionDirectory);
      if (issueReference) {
        publishOrDeferTicketNote(
          issueReference,
          publishTicketOverride,
          executionDirectory,
          specDirectory,
          specDirectoryName,
        );
      }
      pipelineOutcome = "completed";
      return stageResults;
    }
    }
  } catch (pipelineError) {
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
        ? haltManualStagesOnUsageLimit(pipelineError, onlyStages, taskDescription, specDirectory, persistentResumeFlags)
        : haltPipeline(
            pipelineError.message,
            [usageLimitHaltDetail],
            taskDescription,
            specDirectory,
            usageLimitResumeNode,
            usageLimitResumeFlags,
          );
      return stageResults;
    }
    pipelineOutcome = `error: ${pipelineError instanceof Error ? pipelineError.message : String(pipelineError)}`;
    throw pipelineError;
  } finally {
    if (complexityTier !== undefined) {
      console.log(
        `\nroute: tier ${complexityTier}; escalations: ` +
          `${escalationEvents.length > 0 ? escalationEvents.join(", ") : "none"}`,
      );
    }
    appendRunLogEntry({
      schemaVersion: 1,
      runId: randomUUID(),
      startedAt: runStartedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      repositoryPath: workingDirectory,
      specDirectoryName: basename(specDirectory),
      taskDescription,
      complexityTier: complexityTier ?? null,
      resumedFromNode: startNode ?? null,
      manualStages: onlyStages ?? null,
      outcome: pipelineOutcome,
      escalations: escalationEvents,
      totalCostUsd: stageResults.reduce((runningTotal, stageResult) => runningTotal + stageResult.costUsd, 0),
      stages: stageResults.map(({ stageName, modelIdentifier, interactive, costUsd, durationMs, numTurns }) => ({
        stageName,
        modelIdentifier,
        interactive,
        costUsd,
        durationMs,
        numTurns,
      })),
    });
  }
}

export function publishOrDeferTicketNote(
  issueReference: string,
  publishTicketOverride: boolean | undefined,
  executionDirectory: string,
  specDirectory: string,
  specDirectoryName: string,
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
    );
  } catch (ticketError) {
    const failureMessage = ticketError instanceof Error ? ticketError.message : String(ticketError);
    console.log(`ticket: publish failed — ${failureMessage}\nPublish manually with:\n  ${manualPublishCommand}`);
  }
}

export async function resolveComplexityTier(
  taskDescription: string,
  workingDirectory: string,
  specDirectory: string,
  stageResults: StageRunResult[],
): Promise<ComplexityTier> {
  const complexityFilePath = join(specDirectory, "complexity.md");
  if (existsSync(complexityFilePath)) {
    const recordedTier = parseComplexityTier(readFileSync(complexityFilePath, "utf8"));
    console.log(`route: ${recordedTier} (from complexity.md)`);
    return recordedTier;
  }
  const classification = await classifyTaskComplexity(taskDescription, workingDirectory);
  writeSpecFile(specDirectory, "complexity.md", `COMPLEXITY: ${classification.complexityTier}\n`);
  stageResults.push({
    stageName: "route",
    modelIdentifier: routerModelIdentifier,
    interactive: false,
    costUsd: classification.costUsd,
    durationMs: classification.durationMs,
    numTurns: 1,
    resultText: classification.complexityTier,
  });
  console.log(
    `route: ${classification.complexityTier} (router $${classification.costUsd.toFixed(4)}, ` +
      `${(classification.durationMs / 1000).toFixed(0)}s)`,
  );
  return classification.complexityTier;
}

async function runManualStageSequence(
  taskDescription: string,
  workingDirectory: string,
  specDirectory: string,
  onlyStages: string[],
  complexityTier: ComplexityTier,
  interactiveEnabled: boolean,
  stageResults: StageRunResult[],
  persistentResumeFlags: string,
): Promise<string> {
  const requestedStageNames = pipelineStages
    .map((stageDefinition) => stageDefinition.stageName)
    .filter((stageName) => onlyStages.includes(stageName));
  for (const stageDefinition of pipelineStages) {
    if (!onlyStages.includes(stageDefinition.stageName)) continue;
    const runInteractively = stageRunsInteractively(stageDefinition, interactiveEnabled);
    await runAgentNode(
      stageDefinition.stageName as PipelineNodeName,
      modelForStageAtTier(stageDefinition.stageName, complexityTier),
      runInteractively && stageDefinition.buildInteractivePrompt
        ? stageDefinition.buildInteractivePrompt(specDirectory, taskDescription)
        : defaultStagePrompt(stageDefinition, specDirectory, taskDescription, workingDirectory),
      specDirectory,
      workingDirectory,
      stageResults,
      runInteractively,
      {
        currentIndex: requestedStageNames.indexOf(stageDefinition.stageName),
        totalNodes: requestedStageNames.length,
      },
    );

    if (stageDefinition.stageName === "plan") {
      const openQuestionLines = extractUnresolvedMarkerLines(readSpecArtifact(specDirectory, "requirements.md"), "OPEN:");
      if (openQuestionLines.length > 0) {
        return haltPipeline("open questions in requirements.md", openQuestionLines, taskDescription, specDirectory, "research", persistentResumeFlags);
      }
    }
    if (stageDefinition.stageName === "solution") {
      const openSolutionLines = extractUnresolvedMarkerLines(readSpecArtifact(specDirectory, "solution.md"), "OPEN:");
      if (openSolutionLines.length > 0) {
        return haltPipeline("open questions in solution.md", openSolutionLines, taskDescription, specDirectory, "implement", persistentResumeFlags);
      }
    }
    if (stageDefinition.stageName === "review") {
      if (reviewVerdict(readSpecArtifact(specDirectory, "review.md")) === "REQUEST_CHANGES") {
        return haltPipeline(
          "review requested changes",
          [],
          taskDescription,
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context review.md`,
        );
      }
    }
  }
  if (onlyStages.includes("merge-request")) publishAfterMergeRequest(specDirectory, workingDirectory);
  return "completed (manual stages)";
}
