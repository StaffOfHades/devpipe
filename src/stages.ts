import type { Options } from "@anthropic-ai/claude-agent-sdk";

export interface PipelineStageDefinition {
  stageName: string;
  allowedTools: string[];
  disallowedTools?: string[];
  mcpServers?: Options["mcpServers"];
  systemPrompt: string;
  buildPrompt: (specDirectory: string, taskDescription: string) => string;
  buildRetryPrompt?: (specDirectory: string, retryContextFileName: string) => string;
  buildInteractivePrompt?: (specDirectory: string, taskDescription: string) => string;
  interactive?: boolean;
  outputArtifact: string;
}

const semanticSearchMcpServer = {
  "claude-context": {
    command: "npx",
    args: ["@zilliz/claude-context-mcp@latest"],
    env: {
      EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER ?? "Ollama",
      MILVUS_ADDRESS: process.env.MILVUS_ADDRESS ?? "http://localhost:19530",
    },
  },
};

const gitlabMcpServer = {
  gitlab: {
    type: "http" as const,
    url: "https://gitlab.com/api/v4/mcp",
  },
};

export const pipelineStages: PipelineStageDefinition[] = [
  {
    stageName: "plan",
    allowedTools: ["Read", "Glob", "Grep", "Write"],
    disallowedTools: ["Edit", "Bash", "WebSearch"],
    systemPrompt:
      "You are a requirements analyst and technical planner. You produce concise, " +
      "decision-complete spec documents using the spec-authoring skill. You never write " +
      "application code. You read existing specs in specs/ to stay consistent with prior " +
      "decisions. Keep documents terse: decisions and constraints, not prose. You have no " +
      "web access and cannot fetch URLs — never cite a web source or state the current " +
      "version, release, or status of anything external as fact. When a requirement depends " +
      "on such information, add a line 'NEEDS-WEB: <specific question>' and leave the value " +
      "undetermined; a separate web-research stage will answer it.",
    buildPrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Write ${specDirectory}/requirements.md following the spec-authoring skill. ` +
      `Include: goal, acceptance criteria, constraints, out-of-scope, open questions. ` +
      `Under 120 lines.`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md and ${specDirectory}/${retryContextFileName}. ` +
      `The web research in ${retryContextFileName} answers your NEEDS-WEB: questions. Resolve ` +
      `each NEEDS-WEB: line with a DECIDED: line grounded in those findings and update the ` +
      `rest of the document accordingly. Under 120 lines.`,
    buildInteractivePrompt: (specDirectory, taskDescription) =>
      `Task: ${taskDescription}\n\n` +
      `Draft ${specDirectory}/requirements.md following the spec-authoring skill (goal, ` +
      `acceptance criteria, constraints, out-of-scope, open questions; under 120 lines). ` +
      `Then present in chat, tersely: the proposed approach, your concerns, and every ` +
      `question you need answered. I will reply with adjustments and answers; fold each ` +
      `into requirements.md, recording conversational decisions as DECIDED: lines and ` +
      `resolving OPEN: lines the same way. Anything decided in this conversation must ` +
      `land in the file — the transcript is discarded. Iterate until I approve.`,
    interactive: true,
    outputArtifact: "requirements.md",
  },
  {
    stageName: "research",
    allowedTools: ["Read", "Glob", "Grep", "Bash", "Write"],
    disallowedTools: ["Edit"],
    mcpServers: semanticSearchMcpServer,
    systemPrompt:
      "You are a codebase researcher. You locate every file, symbol, and pattern relevant " +
      "to a spec. Use the code-search skill: ripgrep and ast-grep via Bash first, semantic " +
      "search via claude-context only when structural search fails or the question is " +
      "conceptual. You never modify code. Your output is file paths, symbol names, and " +
      "existing conventions the implementer must follow — not code suggestions. You have no " +
      "web access — never state current external facts (library versions, API behavior) from " +
      "memory. When a finding depends on such information, add a line 'NEEDS-WEB: <specific " +
      "question>' and leave it undetermined; a separate web-research stage will answer it.",
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md. Investigate the codebase and write ` +
      `${specDirectory}/research.md: relevant files with line references, existing patterns ` +
      `to follow, integration points, and risks. Under 100 lines.`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, and ` +
      `${specDirectory}/${retryContextFileName}. The web research in ${retryContextFileName} ` +
      `answers your NEEDS-WEB: questions. Resolve each NEEDS-WEB: line in research.md with a ` +
      `DECIDED: line grounded in those findings. Under 100 lines.`,
    outputArtifact: "research.md",
  },
  {
    stageName: "web-research",
    allowedTools: ["WebSearch", "WebFetch", "Read", "Write"],
    disallowedTools: ["Edit", "Bash"],
    systemPrompt:
      "You are a web researcher. You answer specific technical questions using web search " +
      "and page fetches. Every finding cites its source URL. You write terse, decision-ready " +
      "summaries — findings and recommendations, not tutorials. You never modify code.",
    buildPrompt: (specDirectory, needsWebQuestions) =>
      `Questions to research:\n${needsWebQuestions}\n\n` +
      `Answer each using web search. Write ${specDirectory}/web-research.md: one section per ` +
      `question with findings and source URLs. Under 100 lines.`,
    outputArtifact: "web-research.md",
  },
  {
    stageName: "implement",
    allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"],
    systemPrompt:
      "You are a senior implementation engineer. You work strictly from the requirements " +
      "and research documents provided. Follow existing codebase conventions exactly. Run " +
      "the test suite after changes and iterate until green. Record every non-obvious " +
      "decision you make in the plan document as you go.",
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md and ${specDirectory}/research.md. Implement ` +
      `the change. Maintain ${specDirectory}/plan.md as a running log of decisions made. ` +
      `Run tests before declaring completion.`,
    buildRetryPrompt: (specDirectory, retryContextFileName) =>
      `Read ${specDirectory}/requirements.md, ${specDirectory}/research.md, and ` +
      `${specDirectory}/${retryContextFileName}. Your previous implementation attempt did not ` +
      `pass; ${retryContextFileName} records exactly what failed or was found wanting. Address ` +
      `every item in it. Append the decisions you make to ${specDirectory}/plan.md. Run tests ` +
      `before declaring completion.`,
    outputArtifact: "plan.md",
  },
  {
    stageName: "review",
    allowedTools: ["Read", "Glob", "Grep", "Bash", "Write"],
    disallowedTools: ["Edit"],
    systemPrompt:
      "You are an adversarial code reviewer. You review the diff against the requirements " +
      "document. You check: acceptance criteria coverage, convention violations, missing " +
      "tests, security issues, and edge cases. Use git diff via Bash to see changes. You " +
      "never fix anything yourself — you report. Verdict must be APPROVE or REQUEST_CHANGES " +
      "with specific file:line references.",
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md. Run git diff against the pipeline start tag ` +
      `to see all changes. Write ${specDirectory}/review.md with findings and a verdict ` +
      `line: VERDICT: APPROVE or VERDICT: REQUEST_CHANGES.`,
    outputArtifact: "review.md",
  },
  {
    stageName: "merge-request",
    allowedTools: ["Read", "Bash", "Write"],
    mcpServers: gitlabMcpServer,
    systemPrompt:
      "You author merge requests. You summarize from the spec documents, never by re-reading " +
      "the full diff. MR descriptions: what changed, why, how it was tested, linked spec. " +
      "Push the branch and open the MR via the GitLab tools.",
    buildPrompt: (specDirectory) =>
      `Read ${specDirectory}/requirements.md, plan.md, and review.md. Write the merge request ` +
      `description to ${specDirectory}/merge-request.md, then push the current branch and open ` +
      `a GitLab merge request with that description. If no GitLab remote is configured, still ` +
      `write merge-request.md and report that the push was skipped.`,
    outputArtifact: "merge-request.md",
  },
];
