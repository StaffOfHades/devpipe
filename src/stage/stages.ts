import type { EffortLevel, Options } from "@anthropic-ai/claude-agent-sdk";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { WriteScope } from "./guardrails.js";
import { loadPromptFile } from "../platform/prompts.js";
import {
  implementationNotesFileName,
  mergeRequestFileName,
  observationsFileName,
  requirementsFileName,
  researchFileName,
  reviewCoverageFileName,
  reviewFileName,
  reviewTierFileNames,
  solutionFileName,
  tddPlanFileName,
  ticketsFileName,
  webResearchFileName,
} from "../specification/specFileNames.js";
import { specDocumentLineCap } from "../specification/specFormat.js";
import { tddStubToken } from "../tdd/tddPaths.js";
import type { TestFramework } from "../tdd/testFrameworks.js";

// What code knows about the tdd stage's work, computed by the pipeline from the worktree;
// each stage's prompt takes only the part it needs.
export interface TddPromptContext {
  detectedTestFrameworks?: TestFramework[];
  tddFilePaths?: string[];
  tddFilesChangedSinceUnmark?: string[];
  existingTestFilesChangedByTdd?: string[];
}

export const stageNames = [
  "plan",
  "research",
  "web-research",
  "solution",
  "tdd",
  "implement",
  "review",
  "merge-request",
  "tickets",
] as const;

export type StageName = (typeof stageNames)[number];

export interface PipelineStageDefinition {
  stageName: StageName;
  allowedTools: string[];
  disallowedTools?: string[];
  mcpServers?: Options["mcpServers"];
  writeScope: WriteScope;
  // Runaway guard, not a budget: two to three times the largest turn count the run
  // log has recorded for the stage. Interactive sessions are uncapped — the human is.
  maximumTurns: number;
  systemPrompt: string;
  buildPrompt: (specDirectory: string, taskDescription: string, baseCommitSha?: string, tddPromptContext?: TddPromptContext) => string;
  buildRetryPrompt?: (specDirectory: string, retryContextFileName: string, tddPromptContext?: TddPromptContext) => string;
  buildInteractivePrompt?: (specDirectory: string, taskDescription: string, tddPromptContext?: TddPromptContext) => string;
  interactive?: boolean;
  outputArtifact: string;
}

// `tools` is what removes the other built-in schemas from every turn's context;
// `allowedTools` only pre-approves. Skill stays so spec-authoring and code-search load.
export function stageToolSet(stageDefinition: PipelineStageDefinition): string[] {
  return [...stageDefinition.allowedTools, "Skill"];
}

const editInPlaceInstruction =
  "Apply each adjustment with Edit, in place; never rewrite the whole file. ";

// Naming the skill is the fix (specs/0020): a bare line cap without it was ignored, and the
// stages that never named it produced every fence and most overruns found at archive time.
// The cap comes from the lint's own constant, so prompt and lint cannot disagree.
const specAuthoringInstruction =
  `Follow the spec-authoring skill: under ${specDocumentLineCap} lines, no fenced blocks of any kind.`;

// One instruction for both review modes, built from the file list code checks, so the files
// the reviewer is asked for and the files the map check and halts read cannot disagree.
export function reviewMapInstruction(reviewDirectory: string): string {
  const tierFilePaths = reviewTierFileNames.map((fileName) => `${reviewDirectory}/${fileName}`);
  return (
    `Also write the review map, every file even when it has no entries: ${tierFilePaths.join(", ")} ` +
    `(tiers 1 to ${tierFilePaths.length}) and ${reviewDirectory}/${reviewCoverageFileName} (coverage map), ` +
    `each under ${specDocumentLineCap} lines.`
  );
}

// Named in every agent stage's prompt for the same reason as spec-authoring (specs/0020): the
// rules live in the skill, and a skill the prompt never names is ignored. Code harvests the file
// after the stage (src/run/observations.ts), so the folder named here is the one harvest reads.
export function observationsInstruction(workingFolder: string): string {
  return (
    `Friction or surprises in devpipe itself (not this repository's code) go one line each in ` +
    `${workingFolder}/${observationsFileName}, never in your output artifact — follow the observations skill.`
  );
}

// The interactive prompt the human sees is built from the file's unresolved OPEN: lines, so
// a question asked only in chat would be offered as approvable.
const openQuestionsInFileInstruction =
  "Every question you ask me must also stand in the file as an OPEN: line until I answer it — " +
  "I am shown the file's open questions, not your chat, when asked to reply.";

const requirementsAmendmentInstruction =
  `If you amend requirements.md, it stays under its ${specDocumentLineCap}-line cap afterwards.`;

function implementationNotesInstruction(specDirectory: string): string {
  return (
    `Record in ${specDirectory}/implementation-notes.md only your decisions and your departures ` +
    `from the solution, one DECIDED: line each with a one-line why — a decision log, not an ` +
    `account of steps, checks, or test runs. ${specAuthoringInstruction}`
  );
}

function tddWorkInstruction(specDirectory: string, tddPromptContext: TddPromptContext | undefined): string {
  const detectedTestFrameworks = tddPromptContext?.detectedTestFrameworks ?? [];
  const frameworkSentence =
    detectedTestFrameworks.length > 0 ? `Test frameworks detected in this repository: ${detectedTestFrameworks.join(", ")}. ` : "";
  return (
    `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md and ${specDirectory}/solution.md. ` +
    frameworkSentence +
    `Write the failing tests for the DECIDED solution into the repository — new ones, and existing ones ` +
    `changed where the requirements change what they assert — each under its framework's ` +
    `expected-failure marker, and ${specDirectory}/${tddPlanFileName}: every acceptance criterion in ` +
    `requirements.md mapped to at least one test (file and test name) or to a one-line reason it is not ` +
    `unit-testable, then the implementation outline, each test mapped to an outline step. ${specAuthoringInstruction} ` +
    observationsInstruction(specDirectory)
  );
}

// AC5: a spec folder without plan.md (an older run, or a trivial one) gets today's prompt.
function implementTddTargetInstruction(specDirectory: string, tddPromptContext: TddPromptContext | undefined): string {
  if (!existsSync(join(specDirectory, tddPlanFileName))) return "";
  const tddFilePaths = tddPromptContext?.tddFilePaths ?? [];
  const fileListText = tddFilePaths.length > 0 ? ` (${tddFilePaths.join(", ")})` : "";
  return (
    `Read ${specDirectory}/${tddPlanFileName} too: its outline is your order of work, and the tests the tdd stage ` +
    `wrote${fileListText} are your target — make them pass. devpipe has already removed their expected-failure ` +
    `markers. Replace every placeholder whose file name carries ${tddStubToken} with real code at the real path ` +
    `and delete the placeholder; validate fails while one remains. Change a tdd-written file only when its test ` +
    `is wrong, with a DECIDED: line in implementation-notes.md naming the file, why the test was wrong and the ` +
    `fix. If you judge a test wrong but cannot say why or how to fix it, write an OPEN: line in ` +
    `implementation-notes.md naming it and stop: the run halts for the human. `
  );
}

function reviewTddInstruction(specDirectory: string, tddPromptContext: TddPromptContext | undefined): string {
  if (!existsSync(join(specDirectory, tddPlanFileName))) return "";
  const changedTddFiles = tddPromptContext?.tddFilesChangedSinceUnmark ?? [];
  const changedFilesSentence =
    changedTddFiles.length > 0
      ? `Implement changed these tdd-written test files: ${changedTddFiles.join(", ")}. Each needs a DECIDED: ` +
        `line in implementation-notes.md naming it, why the test was wrong and the fix; a changed file without ` +
        `one is a finding.`
      : `Implement changed no tdd-written test file.`;
  const existingTestFiles = tddPromptContext?.existingTestFilesChangedByTdd ?? [];
  const existingTestsSentence =
    existingTestFiles.length > 0
      ? ` The tdd stage changed or removed existing lines in these test files: ${existingTestFiles.join(", ")}. ` +
        `Any existing test it changed or deleted there must be named in ${specDirectory}/${tddPlanFileName} with ` +
        `the acceptance criterion that requires it; one that is not, or that only loosens what the test asserted, ` +
        `is a finding.`
      : "";
  return (
    ` The tests mapped in ${specDirectory}/${tddPlanFileName} were written before the code by the tdd stage; ` +
    `check the work against that file's acceptance-criteria map and outline. ${changedFilesSentence}${existingTestsSentence}`
  );
}

// Tier 4 of the search ladder is opt-in: without a Milvus address the server would be
// spawned through npx on every research stage only to fail its first call.
const semanticSearchMcpServers: Options["mcpServers"] = process.env.MILVUS_ADDRESS
  ? {
      "claude-context": {
        command: "npx",
        args: ["@zilliz/claude-context-mcp@latest"],
        env: {
          EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER ?? "Ollama",
          MILVUS_ADDRESS: process.env.MILVUS_ADDRESS,
        },
      },
    }
  : undefined;

export const pipelineStages: PipelineStageDefinition[] = [
  {
    stageName: "plan",
    allowedTools: ["Read", "Glob", "Grep", "Write", "Edit"],
    disallowedTools: ["Bash", "WebSearch", "WebFetch"],
    writeScope: "spec-folder",
    maximumTurns: 50,
    systemPrompt: loadPromptFile("plan.md"),
    buildPrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Write ${specDirectory}/requirements.md. ` +
      `Include: goal, acceptance criteria, constraints, out-of-scope, open questions. ` +
      `${specAuthoringInstruction} ${observationsInstruction(specDirectory)}`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md and ${specDirectory}/${retryContextFileName}. ` +
      `The web research in ${retryContextFileName} answers your NEEDS-WEB: questions. Resolve ` +
      `each NEEDS-WEB: line with a DECIDED: line grounded in those findings and update the ` +
      `rest of the document accordingly, editing in place. ${specAuthoringInstruction} ${observationsInstruction(specDirectory)}`,
    buildInteractivePrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Draft ${specDirectory}/requirements.md following the spec-authoring skill (goal, ` +
      `acceptance criteria, constraints, out-of-scope, open questions; under ${specDocumentLineCap} lines). ` +
      `Then present in chat, tersely: the requirements as drafted, your concerns, and every ` +
      `question you need answered. I will reply with adjustments and answers; fold each ` +
      `into requirements.md, recording conversational decisions as DECIDED: lines and ` +
      `resolving OPEN: lines the same way. ${editInPlaceInstruction}` +
      `Anything decided in this conversation must land in the file — the transcript is ` +
      `discarded. ${openQuestionsInFileInstruction} ${observationsInstruction(specDirectory)} Iterate until I approve.`,
    interactive: true,
    outputArtifact: requirementsFileName,
  },
  {
    stageName: "research",
    allowedTools: ["Read", "Glob", "Grep", "Bash", "Write", "Edit"],
    disallowedTools: ["WebSearch", "WebFetch"],
    mcpServers: semanticSearchMcpServers,
    writeScope: "spec-folder",
    maximumTurns: 80,
    systemPrompt: loadPromptFile("research.md"),
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md. Investigate the codebase and write ` +
      `${specDirectory}/research.md: relevant files with line references, existing patterns ` +
      `to follow, integration points, and risks. ${specAuthoringInstruction} ${observationsInstruction(specDirectory)}`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, and ` +
      `${specDirectory}/${retryContextFileName}. The web research in ${retryContextFileName} ` +
      `answers your NEEDS-WEB: questions. Resolve each NEEDS-WEB: line in research.md with a ` +
      `DECIDED: line grounded in those findings, editing in place. ${specAuthoringInstruction} ${observationsInstruction(specDirectory)}`,
    outputArtifact: researchFileName,
  },
  {
    stageName: "web-research",
    allowedTools: ["WebSearch", "WebFetch", "Read", "Write", "Edit"],
    disallowedTools: ["Bash"],
    writeScope: "spec-folder",
    maximumTurns: 80,
    systemPrompt: loadPromptFile("web-research.md"),
    buildPrompt: (specDirectory, needsWebQuestions) =>
      `Questions to research:\n${needsWebQuestions}\n\n` +
      `Answer each using web search. Write ${specDirectory}/web-research.md: one section per ` +
      `question with findings and source URLs. ${specAuthoringInstruction} ${observationsInstruction(specDirectory)}`,
    outputArtifact: webResearchFileName,
  },
  {
    stageName: "solution",
    allowedTools: ["Read", "Glob", "Grep", "Write", "Edit"],
    disallowedTools: ["Bash", "WebSearch", "WebFetch"],
    writeScope: "spec-folder",
    maximumTurns: 50,
    systemPrompt: loadPromptFile("solution.md"),
    buildPrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Read ${specDirectory}/requirements.md and ${specDirectory}/research.md. Write ` +
      `${specDirectory}/solution.md following the spec-authoring skill: the build verdict ` +
      `first, then up to four archetype sections (quick-and-dirty, robust, ` +
      `cheap-and-efficient, status-quo), noting convergences instead of padding and listing ` +
      `any acceptance criteria an archetype cannot satisfy. Close with ` +
      `'DECIDED: solution <slug-or-hybrid> — <why>' when one dominates or they converge, or ` +
      `an 'OPEN:' question presenting the choice when they genuinely diverge. Under ` +
      `${specDocumentLineCap} lines. ${requirementsAmendmentInstruction} ${observationsInstruction(specDirectory)}`,
    buildInteractivePrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Draft ${specDirectory}/solution.md following the spec-authoring skill: the build ` +
      `verdict first, then up to four archetype sections (quick-and-dirty, robust, ` +
      `cheap-and-efficient, status-quo) with convergence notes and unsatisfiable acceptance ` +
      `criteria; under ${specDocumentLineCap} lines. ${requirementsAmendmentInstruction} ` +
      `Then present the archetypes in chat, tersely, with your ` +
      `recommendation if one dominates. I will choose, adjust, or mix; record the outcome as ` +
      `'DECIDED: solution <slug-or-hybrid> — <why>' in the file. ${editInPlaceInstruction}` +
      `Anything decided in this conversation must land in the file — the transcript is ` +
      `discarded. ${openQuestionsInFileInstruction} ${observationsInstruction(specDirectory)} Iterate until I approve.`,
    interactive: true,
    outputArtifact: solutionFileName,
  },
  {
    stageName: "tdd",
    // Bash runs the suite; the shell still cannot change the repository (non-owning scope),
    // so Write/Edit, path-checked and committed per file, is the only way tests get in.
    allowedTools: ["Read", "Glob", "Grep", "Bash", "Write", "Edit"],
    disallowedTools: ["WebSearch", "WebFetch"],
    writeScope: "spec-folder-and-tests",
    // No run log yet; between research's and implement's caps until one exists.
    maximumTurns: 120,
    systemPrompt: loadPromptFile("tdd.md"),
    buildPrompt: (specDirectory, taskDescription, _baseCommitSha, tddPromptContext) =>
      `Task: ${taskDescription}\n\n${tddWorkInstruction(specDirectory, tddPromptContext)}`,
    buildInteractivePrompt: (specDirectory, taskDescription, tddPromptContext) =>
      `Task: ${taskDescription}\n\n${tddWorkInstruction(specDirectory, tddPromptContext)} ` +
      `Then present in chat, tersely: the tests by file and name, the outline, and your concerns. I will ` +
      `adjust; fold each adjustment into the tests and ${tddPlanFileName}. ${editInPlaceInstruction}` +
      `Anything decided in this conversation must land in the files — the transcript is discarded. ` +
      `${openQuestionsInFileInstruction} Iterate until I approve.`,
    interactive: true,
    outputArtifact: tddPlanFileName,
  },
  {
    stageName: "implement",
    allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"],
    disallowedTools: ["WebSearch", "WebFetch"],
    writeScope: "repository",
    maximumTurns: 250,
    systemPrompt: loadPromptFile("implement.md"),
    buildPrompt: (specDirectory, _taskDescription, _baseCommitSha, tddPromptContext) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, and ` +
      `${specDirectory}/solution.md. Implement the DECIDED solution. ` +
      implementTddTargetInstruction(specDirectory, tddPromptContext) +
      `${implementationNotesInstruction(specDirectory)} ${observationsInstruction(specDirectory)} Run tests before declaring completion.`,
    buildRetryPrompt: (specDirectory, retryContextFileName, tddPromptContext) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, ` +
      `${specDirectory}/solution.md, and ${specDirectory}/${retryContextFileName}. Your ` +
      `previous implementation attempt did not pass; ${retryContextFileName} records exactly ` +
      `what failed or was found wanting. Address every item in it. ` +
      implementTddTargetInstruction(specDirectory, tddPromptContext) +
      `${implementationNotesInstruction(specDirectory)} Update the notes in place: a decision ` +
      `this attempt changes gets a new DECIDED: line superseding the old one, never a history ` +
      `of attempts. ${observationsInstruction(specDirectory)} Run tests before declaring completion.`,
    outputArtifact: implementationNotesFileName,
  },
  {
    stageName: "review",
    allowedTools: ["Read", "Glob", "Grep", "Bash", "Write", "Edit"],
    disallowedTools: ["WebSearch", "WebFetch"],
    // Write and Edit reach only the spec folder (guardrail hook): the reviewer reports,
    // never fixes, and that is enforced by code rather than by the prompt alone.
    writeScope: "spec-folder",
    maximumTurns: 80,
    systemPrompt: loadPromptFile("review.md"),
    buildPrompt: (specDirectory, _taskDescription, baseCommitSha, tddPromptContext) =>
      `Read ${specDirectory}/requirements.md and ${specDirectory}/solution.md; consult ` +
      `${specDirectory}/implementation-notes.md for recorded reasoning behind departures.` +
      `${reviewTddInstruction(specDirectory, tddPromptContext)} ` +
      `The run started from commit ${baseCommitSha ?? "(see base-commit.md)"}; run ` +
      `git diff ${baseCommitSha ?? "<base commit>"} via Bash to see all changes. Write ` +
      `${specDirectory}/review.md with findings and a verdict line: VERDICT: APPROVE or ` +
      `VERDICT: REQUEST_CHANGES. ${reviewMapInstruction(specDirectory)} ${specAuthoringInstruction} ` +
      `Cite command output by what it showed, never by pasting it. ${observationsInstruction(specDirectory)}`,
    outputArtifact: reviewFileName,
  },
  {
    stageName: "merge-request",
    allowedTools: ["Read", "Write", "Edit"],
    // Pushing and opening the MR are deterministic code after this stage (src/pipeline/publish.ts).
    disallowedTools: ["Bash", "WebSearch", "WebFetch"],
    writeScope: "spec-folder-and-summary",
    maximumTurns: 40,
    systemPrompt: loadPromptFile("merge-request.md"),
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md, solution.md, implementation-notes.md, and ` +
      `review.md — and issue.md, review-tier-1.md and review-tier-2.md if they exist. Write two files. First, the feature summary at ` +
      `specs/${basename(specDirectory)}.md inside your current working directory (the repository): ` +
      `it is committed and merged with the code, the lasting record of this change once the ` +
      `working spec documents are gone. Under 60 lines, following the spec-authoring skill's ` +
      `committed-summary rules: YAML frontmatter first (type: feature-summary, title, a ` +
      `one-line description, tags), then goal, the decisions that shaped the change as ` +
      `DECIDED: lines, the chosen solution and why, deferred items and follow-ups, how it was ` +
      `verified. Second, the merge request ` +
      `description at ${specDirectory}/merge-request.md, whose first line is '# <MR title>'. ` +
      `If ${specDirectory}/issue.md exists, also write ` +
      `${specDirectory}/ticket-note.md: a 3-6 sentence update for the ticket's watchers — ` +
      `what was built and any issues surfaced in review.md; no pipeline internals. Do not ` +
      `post anything anywhere. ${observationsInstruction(specDirectory)}`,
    outputArtifact: mergeRequestFileName,
  },
  {
    stageName: "tickets",
    allowedTools: ["Read", "Glob", "Grep", "Write", "Edit"],
    disallowedTools: ["Bash", "WebSearch", "WebFetch"],
    writeScope: "spec-folder",
    maximumTurns: 60,
    systemPrompt: loadPromptFile("tickets.md"),
    buildPrompt: (documentDirectory, documentPath) =>
      `Read ${documentPath}. Break it down into the smallest set of independently ` +
      `deliverable tickets and write ${documentDirectory}/tickets.md: one '## TICKET: <title>' ` +
      `section per ticket with a self-contained body, optional 'PARENT:' and 'RELATES:' lines, ` +
      `parents before children. Investigate the repository where it sharpens a ticket's scope. ` +
      observationsInstruction(documentDirectory),
    buildInteractivePrompt: (documentDirectory, documentPath) =>
      `Read ${documentPath}. Draft ${documentDirectory}/tickets.md: one '## TICKET: <title>' ` +
      `section per ticket with a self-contained body, optional 'PARENT:' and 'RELATES:' lines, ` +
      `parents before children. Then present the breakdown in chat, tersely: each ticket in a ` +
      `line, your scoping concerns, and any question you need answered. I will merge, split, ` +
      `re-scope, or drop tickets; fold every adjustment into the file. ${editInPlaceInstruction}` +
      `The transcript is discarded. ${observationsInstruction(documentDirectory)} Iterate until I approve.`,
    interactive: true,
    outputArtifact: ticketsFileName,
  },
];

// Opus 5.6, Sonnet 5.6 and Haiku 5.5 default to medium effort where the 4.x models the stage
// prompts were tuned on ran at high; pinning it keeps a model swap from silently
// reasoning less. The router keeps the model default — a one-line rating.
export const stageEffortLevel: EffortLevel = "high";

export function stageDefinitionByName(stageName: StageName): PipelineStageDefinition {
  const stageDefinition = pipelineStages.find((candidate) => candidate.stageName === stageName);
  if (!stageDefinition) throw new Error(`unknown stage: ${stageName}`);
  return stageDefinition;
}
