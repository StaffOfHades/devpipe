import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { basename } from "node:path";
import type { WriteScope } from "./guardrails.js";
import { loadPromptFile } from "./prompts.js";

export interface PipelineStageDefinition {
  stageName: string;
  allowedTools: string[];
  disallowedTools?: string[];
  mcpServers?: Options["mcpServers"];
  writeScope: WriteScope;
  // Runaway guard, not a budget: two to three times the largest turn count the run
  // log has recorded for the stage. Interactive sessions are uncapped — the human is.
  maximumTurns: number;
  systemPrompt: string;
  buildPrompt: (specDirectory: string, taskDescription: string, baseCommitSha?: string) => string;
  buildRetryPrompt?: (specDirectory: string, retryContextFileName: string) => string;
  buildInteractivePrompt?: (specDirectory: string, taskDescription: string) => string;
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
      `Write ${specDirectory}/requirements.md following the spec-authoring skill. ` +
      `Include: goal, acceptance criteria, constraints, out-of-scope, open questions. ` +
      `Under 120 lines.`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md and ${specDirectory}/${retryContextFileName}. ` +
      `The web research in ${retryContextFileName} answers your NEEDS-WEB: questions. Resolve ` +
      `each NEEDS-WEB: line with a DECIDED: line grounded in those findings and update the ` +
      `rest of the document accordingly, editing in place. Under 120 lines.`,
    buildInteractivePrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Draft ${specDirectory}/requirements.md following the spec-authoring skill (goal, ` +
      `acceptance criteria, constraints, out-of-scope, open questions; under 120 lines). ` +
      `Then present in chat, tersely: the requirements as drafted, your concerns, and every ` +
      `question you need answered. I will reply with adjustments and answers; fold each ` +
      `into requirements.md, recording conversational decisions as DECIDED: lines and ` +
      `resolving OPEN: lines the same way. ${editInPlaceInstruction}` +
      `Anything decided in this conversation must land in the file — the transcript is ` +
      `discarded. Iterate until I approve.`,
    interactive: true,
    outputArtifact: "requirements.md",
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
      `to follow, integration points, and risks. Under 100 lines.`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, and ` +
      `${specDirectory}/${retryContextFileName}. The web research in ${retryContextFileName} ` +
      `answers your NEEDS-WEB: questions. Resolve each NEEDS-WEB: line in research.md with a ` +
      `DECIDED: line grounded in those findings, editing in place. Under 100 lines.`,
    outputArtifact: "research.md",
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
      `question with findings and source URLs. Under 100 lines.`,
    outputArtifact: "web-research.md",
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
      `an 'OPEN:' question presenting the choice when they genuinely diverge. Under 120 lines.`,
    buildInteractivePrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Draft ${specDirectory}/solution.md following the spec-authoring skill: the build ` +
      `verdict first, then up to four archetype sections (quick-and-dirty, robust, ` +
      `cheap-and-efficient, status-quo) with convergence notes and unsatisfiable acceptance ` +
      `criteria; under 120 lines. Then present the archetypes in chat, tersely, with your ` +
      `recommendation if one dominates. I will choose, adjust, or mix; record the outcome as ` +
      `'DECIDED: solution <slug-or-hybrid> — <why>' in the file. ${editInPlaceInstruction}` +
      `Anything decided in this conversation must land in the file — the transcript is ` +
      `discarded. Iterate until I approve.`,
    interactive: true,
    outputArtifact: "solution.md",
  },
  {
    stageName: "implement",
    allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"],
    disallowedTools: ["WebSearch", "WebFetch"],
    writeScope: "repository",
    maximumTurns: 250,
    systemPrompt: loadPromptFile("implement.md"),
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, and ` +
      `${specDirectory}/solution.md. Implement the DECIDED solution. Maintain ` +
      `${specDirectory}/implementation-notes.md as a running log of decisions made and any ` +
      `departures from the solution, with reasoning. Run tests before declaring completion.`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, ` +
      `${specDirectory}/solution.md, and ${specDirectory}/${retryContextFileName}. Your ` +
      `previous implementation attempt did not pass; ${retryContextFileName} records exactly ` +
      `what failed or was found wanting. Address every item in it. Append the decisions you ` +
      `make to ${specDirectory}/implementation-notes.md. Run tests before declaring completion.`,
    outputArtifact: "implementation-notes.md",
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
    buildPrompt: (specDirectory, _taskDescription, baseCommitSha) =>
      `Read ${specDirectory}/requirements.md and ${specDirectory}/solution.md; consult ` +
      `${specDirectory}/implementation-notes.md for recorded reasoning behind departures. ` +
      `The run started from commit ${baseCommitSha ?? "(see base-commit.md)"}; run ` +
      `git diff ${baseCommitSha ?? "<base commit>"} via Bash to see all changes. Write ` +
      `${specDirectory}/review.md with findings and a verdict line: VERDICT: APPROVE or ` +
      `VERDICT: REQUEST_CHANGES.`,
    outputArtifact: "review.md",
  },
  {
    stageName: "merge-request",
    allowedTools: ["Read", "Write", "Edit"],
    // Pushing and opening the MR are deterministic code after this stage (src/publish.ts).
    disallowedTools: ["Bash", "WebSearch", "WebFetch"],
    writeScope: "spec-folder-and-summary",
    maximumTurns: 40,
    systemPrompt: loadPromptFile("merge-request.md"),
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md, solution.md, implementation-notes.md, and ` +
      `review.md — and issue.md if it exists. Write two files. First, the feature summary at ` +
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
      `post anything anywhere.`,
    outputArtifact: "merge-request.md",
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
      `parents before children. Investigate the repository where it sharpens a ticket's scope.`,
    buildInteractivePrompt: (documentDirectory, documentPath) =>
      `Read ${documentPath}. Draft ${documentDirectory}/tickets.md: one '## TICKET: <title>' ` +
      `section per ticket with a self-contained body, optional 'PARENT:' and 'RELATES:' lines, ` +
      `parents before children. Then present the breakdown in chat, tersely: each ticket in a ` +
      `line, your scoping concerns, and any question you need answered. I will merge, split, ` +
      `re-scope, or drop tickets; fold every adjustment into the file. ${editInPlaceInstruction}` +
      `The transcript is discarded. Iterate until I approve.`,
    interactive: true,
    outputArtifact: "tickets.md",
  },
];
