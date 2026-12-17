import { query } from "@anthropic-ai/claude-agent-sdk";
import { claudeExecutableOptions, UsageLimitWatcher } from "./claudeCli.js";
import { loadPromptFile } from "./prompts.js";
import { issueExtrasFileName, issueFileName } from "./specFormat.js";
import { sonnetModelIdentifier } from "./router.js";
import { stageTokenUsageFromResult, type StageTokenUsage } from "./runLog.js";
import { StageProgress } from "./terminal.js";

// The summary runs before routing and the router reads its output, so its model cannot be
// routed: one fixed model at every tier (specs/0031, owner 2026-12-05).
export const ticketSummaryModelIdentifier = sonnetModelIdentifier;
export const ticketSummaryStepName = "issue-summary";
export const ticketSummaryPercentLimit = 66;
export const ticketSummarySectionHeadings = [
  "Goal",
  "Decisions",
  "Constraints",
  "Open questions",
  "Related tickets",
  "Links worth following",
] as const;
export const ticketSummaryEmptySectionText = "None.";

const ticketSummarySystemPrompt = loadPromptFile("issue-summary.md");

export interface TicketSummaryAnswer {
  summaryText: string;
  costUsd: number;
  durationMs: number;
  endedEarlySubtype?: string;
  tokenUsage?: StageTokenUsage;
}

// The input is the record as written, verbatim (AC4b): nothing refetched, no URL followed.
export function ticketSummaryPrompt(issueMarkdown: string, issueExtrasMarkdown: string | undefined): string {
  const extrasSection = issueExtrasMarkdown === undefined ? "" : `\n\n${issueExtrasFileName}:\n\n${issueExtrasMarkdown}`;
  return `${issueFileName}:\n\n${issueMarkdown}${extrasSection}`;
}

export function ticketSummaryRatio(summaryText: string, inputCharacterCount: number): number {
  return summaryText.length / inputCharacterCount;
}

// Inclusive (AC4c, AC4d), and compared in integers so 660 of 1000 never rounds above 66%.
export function ticketSummaryWithinLimit(summaryText: string, inputCharacterCount: number): boolean {
  return summaryText.length * 100 <= inputCharacterCount * ticketSummaryPercentLimit;
}

// Every section is written, in order, and an empty one says exactly "None.": a missing section
// would leave a reader unable to tell "the record holds nothing" from "the model skipped it"
// (specs/0031, owner 2026-12-07). Scored by the summary eval; never a run gate.
export function ticketSummaryShapeProblems(summaryText: string): string[] {
  const shapeProblems: string[] = [];
  const sections: { heading: string; bodyLines: string[] }[] = [];
  let textBeforeFirstSection = "";
  for (const line of summaryText.split("\n")) {
    const headingMatch = /^## (.+?)\s*$/.exec(line);
    if (headingMatch) sections.push({ heading: headingMatch[1], bodyLines: [] });
    else if (sections.length === 0) textBeforeFirstSection += line.trim();
    else sections[sections.length - 1].bodyLines.push(line);
  }
  if (textBeforeFirstSection !== "") shapeProblems.push("text before the first section");

  const expectedHeadings: readonly string[] = ticketSummarySectionHeadings;
  const writtenHeadings = sections.map((section) => section.heading);
  const missingHeadings = expectedHeadings.filter((heading) => !writtenHeadings.includes(heading));
  const unexpectedHeadings = writtenHeadings.filter((heading) => !expectedHeadings.includes(heading));
  for (const heading of missingHeadings) shapeProblems.push(`no "${heading}" section`);
  for (const heading of unexpectedHeadings) shapeProblems.push(`unexpected "${heading}" section`);
  if (missingHeadings.length === 0 && unexpectedHeadings.length === 0 && writtenHeadings.join("\n") !== expectedHeadings.join("\n")) {
    shapeProblems.push("sections repeated or out of order");
  }

  for (const section of sections) {
    const sectionBody = section.bodyLines.join("\n").trim();
    if (sectionBody === "") {
      shapeProblems.push(`"${section.heading}" is blank, not "${ticketSummaryEmptySectionText}"`);
    } else if (/^none\b/i.test(sectionBody) && sectionBody !== ticketSummaryEmptySectionText) {
      shapeProblems.push(`"${section.heading}" says "${sectionBody.split("\n")[0]}", not "${ticketSummaryEmptySectionText}"`);
    }
  }
  return shapeProblems;
}

// Shaped like askRouter: one tool-less query() and no MCP server. Unlike the router it reads
// the result subtype, since a capped or errored session's text is no summary (AC3).
export async function askTicketSummary(summaryPrompt: string, workingDirectory: string): Promise<TicketSummaryAnswer> {
  const summaryStartTime = Date.now();
  let summaryText = "";
  let costUsd = 0;
  let endedEarlySubtype: string | undefined;
  let tokenUsage: StageTokenUsage | undefined;
  const usageLimitWatcher = new UsageLimitWatcher();
  const summaryProgress = new StageProgress(ticketSummaryStepName, workingDirectory);
  summaryProgress.start();

  try {
    for await (const message of query({
      prompt: summaryPrompt,
      options: {
        ...claudeExecutableOptions(),
        cwd: workingDirectory,
        model: ticketSummaryModelIdentifier,
        systemPrompt: ticketSummarySystemPrompt,
        allowedTools: [],
        disallowedTools: ["*"],
        maxTurns: 2,
      },
    })) {
      usageLimitWatcher.observe(message);
      if (message.type === "result") {
        summaryText = "result" in message ? String(message.result ?? "") : "";
        costUsd = "total_cost_usd" in message ? Number(message.total_cost_usd ?? 0) : 0;
        tokenUsage = stageTokenUsageFromResult(message);
        if (message.subtype !== "success") endedEarlySubtype = message.subtype;
      }
    }
  } catch (sessionError) {
    if (!usageLimitWatcher.limitReached) throw sessionError;
  } finally {
    summaryProgress.stop();
  }
  if (usageLimitWatcher.limitReached) {
    throw usageLimitWatcher.limitError(ticketSummaryStepName, ticketSummaryModelIdentifier, costUsd);
  }

  return { summaryText, costUsd, durationMs: Date.now() - summaryStartTime, endedEarlySubtype, tokenUsage };
}
