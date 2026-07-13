import { query } from "@anthropic-ai/claude-agent-sdk";
import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pipelineStages, type PipelineStageDefinition } from "./stages.js";
import { buildStageHooks } from "./hooks.js";
import {
  classifyTaskComplexity,
  escalateModelIdentifier,
  modelForStageAtTier,
  parseComplexityTier,
  type ComplexityTier,
} from "./router.js";
import { runInteractiveStage } from "./interactive.js";

export interface StageRunResult {
  stageName: string;
  costUsd: number;
  durationMs: number;
  numTurns: number;
  resultText: string;
}

export type PipelineNodeName =
  | "plan"
  | "research"
  | "web-research"
  | "implement"
  | "validate"
  | "review"
  | "merge-request";

export const pipelineNodeNames: PipelineNodeName[] = [
  "plan",
  "research",
  "implement",
  "validate",
  "review",
  "merge-request",
];

const maximumValidationRetries = 2;
const maximumReviewIterations = 2;

export function extractMarkerLines(documentText: string, marker: string): string[] {
  return documentText.split("\n").filter((line) => line.trimStart().startsWith(marker));
}

export function extractUnresolvedMarkerLines(documentText: string, marker: string): string[] {
  const documentLines = documentText.split("\n");
  const unresolvedQuestions: string[] = [];
  for (let lineIndex = 0; lineIndex < documentLines.length; lineIndex += 1) {
    if (!documentLines[lineIndex].trimStart().startsWith(marker)) continue;
    let nextContentIndex = lineIndex + 1;
    while (nextContentIndex < documentLines.length && documentLines[nextContentIndex].trim() === "") {
      nextContentIndex += 1;
    }
    const resolvedByDecidedLine =
      nextContentIndex < documentLines.length &&
      documentLines[nextContentIndex].trimStart().startsWith("DECIDED:");
    if (!resolvedByDecidedLine) unresolvedQuestions.push(documentLines[lineIndex].trim());
  }
  return unresolvedQuestions;
}

export function reviewVerdict(reviewDocument: string): "APPROVE" | "REQUEST_CHANGES" | "MISSING" {
  if (reviewDocument.includes("VERDICT: REQUEST_CHANGES")) return "REQUEST_CHANGES";
  if (reviewDocument.includes("VERDICT: APPROVE")) return "APPROVE";
  return "MISSING";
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

function nextSpecDirectoryName(specsRoot: string, taskDescription: string): string {
  const existingSpecCount = existsSync(specsRoot)
    ? readdirSync(specsRoot).filter((entry) => /^\d{4}-/.test(entry)).length
    : 0;
  const sequenceNumber = String(existingSpecCount + 1).padStart(4, "0");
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
      console.log(`validate: pass — ${validationCommand}`);
    } catch (validationError) {
      const executionError = validationError as { stdout?: Buffer; stderr?: Buffer };
      const combinedOutput = `${executionError.stdout ?? ""}\n${executionError.stderr ?? ""}`;
      const outputTail = combinedOutput.split("\n").slice(-50).join("\n");
      failureReports.push(`FAILED: ${validationCommand}\n${outputTail}`);
      console.log(`validate: FAIL — ${validationCommand}`);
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
): Promise<StageRunResult> {
  const stageStartTime = Date.now();
  let costUsd = 0;
  let numTurns = 0;
  let resultText = "";

  for await (const message of query({
    prompt: stagePrompt,
    options: {
      cwd: workingDirectory,
      model: modelIdentifier,
      systemPrompt: stageDefinition.systemPrompt,
      allowedTools: stageDefinition.allowedTools,
      disallowedTools: stageDefinition.disallowedTools,
      mcpServers: stageDefinition.mcpServers,
      permissionMode: "acceptEdits",
      settingSources: ["project"],
      hooks: buildStageHooks(stageDefinition.stageName, workingDirectory, join(specDirectory, "audit.log")),
    },
  })) {
    if (message.type === "result") {
      resultText = "result" in message ? String(message.result ?? "") : "";
      costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
      numTurns = "num_turns" in message ? Number(message.num_turns ?? 0) : 0;
    }
  }

  return {
    stageName: stageDefinition.stageName,
    costUsd,
    durationMs: Date.now() - stageStartTime,
    numTurns,
    resultText,
  };
}

function stageRunsInteractively(stageDefinition: PipelineStageDefinition, interactiveEnabled: boolean): boolean {
  return interactiveEnabled && stageDefinition.interactive === true && process.stdin.isTTY === true;
}

async function runAgentNode(
  nodeName: PipelineNodeName,
  modelIdentifier: string,
  stagePrompt: string,
  specDirectory: string,
  workingDirectory: string,
  stageResults: StageRunResult[],
  interactive = false,
): Promise<void> {
  const stageDefinition = stageDefinitionByName(nodeName);
  console.log(`\n=== stage: ${stageDefinition.stageName} (${modelIdentifier}${interactive ? ", interactive" : ""}) ===`);
  const stageResult = interactive
    ? await runInteractiveStage(stageDefinition, modelIdentifier, stagePrompt, specDirectory, workingDirectory)
    : await runStage(stageDefinition, modelIdentifier, stagePrompt, specDirectory, workingDirectory);
  stageResults.push(stageResult);
  console.log(
    `=== done: ${stageResult.stageName} | $${stageResult.costUsd.toFixed(4)} | ` +
      `${stageResult.numTurns} turns | ${(stageResult.durationMs / 1000).toFixed(0)}s ===`,
  );
}

function haltPipeline(
  haltReason: string,
  detailLines: string[],
  taskDescription: string,
  specDirectory: string,
  resumeNode: PipelineNodeName,
): void {
  console.log(`\n=== HALT: ${haltReason} ===`);
  for (const detailLine of detailLines) console.log(detailLine);
  console.log(
    `\nResolve in ${specDirectory}, then resume with:\n` +
      `  devpipe "${taskDescription}" --spec ${basename(specDirectory)} --from ${resumeNode}`,
  );
}

export async function runPipeline(
  taskDescription: string,
  workingDirectory: string,
  onlyStages?: string[],
  resumeSpecDirectoryName?: string,
  startNode?: PipelineNodeName,
  interactiveEnabled = true,
): Promise<StageRunResult[]> {
  const specsRoot = join(workingDirectory, "specs");
  const specDirectory = resumeSpecDirectoryName
    ? join(specsRoot, resumeSpecDirectoryName)
    : join(specsRoot, nextSpecDirectoryName(specsRoot, taskDescription));

  if (resumeSpecDirectoryName) {
    if (!existsSync(specDirectory)) throw new Error(`spec directory not found: ${specDirectory}`);
  } else {
    mkdirSync(specDirectory, { recursive: true });
    execFileSync("git", ["tag", "-f", "pipeline-start"], { cwd: workingDirectory });
  }

  const stageResults: StageRunResult[] = [];
  const complexityTier = await resolveComplexityTier(
    taskDescription,
    workingDirectory,
    specDirectory,
    stageResults,
  );

  if (onlyStages) {
    const manualResults = await runManualStageSequence(
      taskDescription,
      workingDirectory,
      specDirectory,
      onlyStages,
      complexityTier,
      interactiveEnabled,
    );
    return [...stageResults, ...manualResults];
  }

  let currentNode: PipelineNodeName = startNode ?? "plan";
  let validationRetryCount = 0;
  let reviewIterationCount = 0;
  let retryContextFileName: string | undefined;
  const webResearchCompletedStages = new Set<PipelineNodeName>();
  let implementModelIdentifier = modelForStageAtTier("implement", complexityTier);
  const escalationEvents: string[] = [];

  const escalateImplementModel = (retryReason: string): void => {
    const escalatedModelIdentifier = escalateModelIdentifier(implementModelIdentifier);
    if (escalatedModelIdentifier !== implementModelIdentifier) {
      escalationEvents.push(`implement ${implementModelIdentifier} → ${escalatedModelIdentifier} (${retryReason})`);
      implementModelIdentifier = escalatedModelIdentifier;
    }
  };

  try {
    while (true) {
    if (currentNode === "validate") {
      console.log("\n=== stage: validate (code gate) ===");
      const validationOutcome = runValidationNode(workingDirectory);
      if (validationOutcome.passed) {
        currentNode = "review";
        continue;
      }
      if (validationRetryCount >= maximumValidationRetries) {
        haltPipeline(
          `validation still failing after ${maximumValidationRetries} retries`,
          [validationOutcome.failureReport],
          taskDescription,
          specDirectory,
          "implement",
        );
        return stageResults;
      }
      validationRetryCount += 1;
      writeFileSync(
        join(specDirectory, "validation.md"),
        `# Validation failures (attempt ${validationRetryCount})\n\n${validationOutcome.failureReport}\n`,
      );
      retryContextFileName = "validation.md";
      escalateImplementModel(`validation retry ${validationRetryCount}`);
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
          : stageDefinition.buildPrompt(specDirectory, taskDescription);
    retryContextFileName = undefined;

    const nodeModelIdentifier =
      currentNode === "implement" ? implementModelIdentifier : modelForStageAtTier(currentNode, complexityTier);
    await runAgentNode(
      currentNode,
      nodeModelIdentifier,
      stagePrompt,
      specDirectory,
      workingDirectory,
      stageResults,
      runInteractively,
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
            workingDirectory,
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
        haltPipeline(
          "open questions in requirements.md",
          openQuestionLines,
          taskDescription,
          specDirectory,
          "research",
        );
        return stageResults;
      }
      currentNode = "research";
    } else if (currentNode === "research") {
      currentNode = "implement";
    } else if (currentNode === "implement") {
      currentNode = "validate";
    } else if (currentNode === "review") {
      const verdict = reviewVerdict(readSpecArtifact(specDirectory, "review.md"));
      if (verdict === "APPROVE") {
        currentNode = "merge-request";
      } else if (verdict === "REQUEST_CHANGES") {
        if (reviewIterationCount >= maximumReviewIterations) {
          haltPipeline(
            `review still requesting changes after ${maximumReviewIterations} implement iterations`,
            extractMarkerLines(readSpecArtifact(specDirectory, "review.md"), "VERDICT:"),
            taskDescription,
            specDirectory,
            "implement",
          );
          return stageResults;
        }
        reviewIterationCount += 1;
        retryContextFileName = "review.md";
        escalateImplementModel(`review iteration ${reviewIterationCount}`);
        currentNode = "implement";
      } else {
        haltPipeline("review.md has no VERDICT line", [], taskDescription, specDirectory, "review");
        return stageResults;
      }
    } else if (currentNode === "merge-request") {
      return stageResults;
    }
    }
  } finally {
    console.log(
      `\nroute: tier ${complexityTier}; escalations: ` +
        `${escalationEvents.length > 0 ? escalationEvents.join(", ") : "none"}`,
    );
  }
}

async function resolveComplexityTier(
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
  writeFileSync(complexityFilePath, `COMPLEXITY: ${classification.complexityTier}\n`);
  stageResults.push({
    stageName: "route",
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
): Promise<StageRunResult[]> {
  const stageResults: StageRunResult[] = [];
  for (const stageDefinition of pipelineStages) {
    if (!onlyStages.includes(stageDefinition.stageName)) continue;
    const runInteractively = stageRunsInteractively(stageDefinition, interactiveEnabled);
    await runAgentNode(
      stageDefinition.stageName as PipelineNodeName,
      modelForStageAtTier(stageDefinition.stageName, complexityTier),
      runInteractively && stageDefinition.buildInteractivePrompt
        ? stageDefinition.buildInteractivePrompt(specDirectory, taskDescription)
        : stageDefinition.buildPrompt(specDirectory, taskDescription),
      specDirectory,
      workingDirectory,
      stageResults,
      runInteractively,
    );

    if (stageDefinition.stageName === "plan") {
      const openQuestionLines = extractUnresolvedMarkerLines(readSpecArtifact(specDirectory, "requirements.md"), "OPEN:");
      if (openQuestionLines.length > 0) {
        haltPipeline("open questions in requirements.md", openQuestionLines, taskDescription, specDirectory, "research");
        break;
      }
    }
    if (stageDefinition.stageName === "review") {
      if (reviewVerdict(readSpecArtifact(specDirectory, "review.md")) === "REQUEST_CHANGES") {
        haltPipeline("review requested changes", [], taskDescription, specDirectory, "implement");
        break;
      }
    }
  }
  return stageResults;
}
