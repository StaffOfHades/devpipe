import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { issueTaskDescription, trackerTicketMarkdown, type TrackerTicket } from "./tracker.js";
import type { ComplexityTier } from "./router.js";

// Level 1: the task text alone (runs without --issue, review, tickets). Level 2: the task
// text plus the ticket as recorded in issue.md (specs/0022). Level 3 is not built.
export type ContextLevel = 1 | 2;

export type ContextSufficiency = "not-enough" | "enough" | "too-much";

export const routerTicketCharacterCap = 20000;

// The why is the router's own free text; a runaway line must not bloat complexity.md
// or every run-log line after it.
const contextWhyCharacterCap = 500;

export interface RouterInput {
  taskText: string;
  ticketMarkdown?: string;
  givenContextLevel: ContextLevel;
}

export interface RouterSelfReport {
  judgedContextLevel: ContextLevel | null;
  contextSufficiency: ContextSufficiency | null;
  contextWhy: string | null;
}

export type RoutingSource = "pinned" | "recorded" | "routed";

// givenContextLevel and selfReport are null unless the router was asked this run: a pin
// or a recorded complexity.md means no input was sent and nothing was judged.
export interface RoutingDecision {
  complexityTier: ComplexityTier;
  source: RoutingSource;
  givenContextLevel: ContextLevel | null;
  selfReport: RouterSelfReport | null;
}

export function levelOneRouterInput(taskText: string): RouterInput {
  return { taskText, givenContextLevel: 1 };
}

// The cap applies to the ticket only: the task text is the pointer plus any extra
// instructions, bounded by the command line, and capping it would change level 1 inputs.
export function composeRouterInput(taskText: string, issueMarkdown: string): RouterInput {
  if (issueMarkdown.trim() === "") return levelOneRouterInput(taskText);
  return { taskText, ticketMarkdown: issueMarkdown.slice(0, routerTicketCharacterCap), givenContextLevel: 2 };
}

// Reads issue.md from the spec folder rather than taking the fetched ticket, so a fresh
// --issue run and a forced re-rating on resume (where nothing was fetched) rate the same text.
export function routerInputForRun(taskText: string, specDirectory: string): RouterInput {
  const issuePath = join(specDirectory, "issue.md");
  return composeRouterInput(taskText, existsSync(issuePath) ? readFileSync(issuePath, "utf8") : "");
}

export function routerInputForTicket(trackerTicket: TrackerTicket, extraInstructions: string): RouterInput {
  return composeRouterInput(
    issueTaskDescription(trackerTicket, extraInstructions),
    trackerTicketMarkdown(trackerTicket),
  );
}

export function renderRouterPrompt(routerInput: RouterInput): string {
  const taskSection = `Task: ${routerInput.taskText}`;
  return routerInput.ticketMarkdown === undefined
    ? taskSection
    : `${taskSection}\n\nTicket:\n${routerInput.ticketMarkdown}`;
}

// Leading bullets, quotes and emphasis are dropped so a decorated report line still reads;
// the prefix tolerates emphasis around its colon (`**CONTEXT-LEVEL:** 2`).
function reportLineValue(answerText: string, reportPrefix: string): string | undefined {
  const prefixPattern = new RegExp(`^${reportPrefix}[*_]*:[*_]*\\s*(.*)$`, "i");
  for (const answerLine of answerText.split("\n")) {
    const undecoratedLine = answerLine.replace(/^[\s>*_+-]+/, "");
    const prefixMatch = prefixPattern.exec(undecoratedLine);
    if (prefixMatch) return prefixMatch[1].trim();
  }
  return undefined;
}

// Lenient by contract (R10): anything missing or malformed reads as null — unreported —
// and nothing here can influence the tier.
export function parseRouterSelfReport(answerText: string): RouterSelfReport {
  const levelValue = reportLineValue(answerText, "CONTEXT-LEVEL");
  const levelMatch = levelValue === undefined ? null : /^[*_]*([12])\b[*_]*\s*(?:[—–:|-]+\s*)?(.*)$/.exec(levelValue);
  const contextWhy = levelMatch?.[2].trim().slice(0, contextWhyCharacterCap) || null;

  const sufficiencyValue = reportLineValue(answerText, "CONTEXT-SUFFICIENCY")?.toLowerCase();
  const sufficiencyMatch =
    sufficiencyValue === undefined ? null : /^[*_]*(not[-\s_]enough|too[-\s_]much|enough)\b/.exec(sufficiencyValue);

  return {
    judgedContextLevel: levelMatch ? (Number(levelMatch[1]) as ContextLevel) : null,
    contextSufficiency: sufficiencyMatch ? (sufficiencyMatch[1].replace(/[\s_]/, "-") as ContextSufficiency) : null,
    contextWhy,
  };
}

export function isRouterSelfReportComplete(selfReport: RouterSelfReport | null): boolean {
  return (
    selfReport !== null &&
    selfReport.judgedContextLevel !== null &&
    selfReport.contextSufficiency !== null &&
    selfReport.contextWhy !== null
  );
}

// complexity.md is read back by parseComplexityTier (first COMPLEXITY: line wins), so the
// report lines below it never affect resume or a human's tier override.
export function complexityRecordText(routingDecision: RoutingDecision): string {
  const tierLine = `COMPLEXITY: ${routingDecision.complexityTier}\n`;
  if (routingDecision.source !== "routed") return tierLine;
  const selfReport = routingDecision.selfReport;
  const judgedLevelText =
    selfReport?.judgedContextLevel == null
      ? "unreported"
      : `${selfReport.judgedContextLevel}${selfReport.contextWhy ? ` — ${selfReport.contextWhy}` : ""}`;
  return (
    tierLine +
    `Given context level: ${routingDecision.givenContextLevel}\n` +
    `Judged context level: ${judgedLevelText}\n` +
    `Context sufficiency: ${selfReport?.contextSufficiency ?? "unreported"}\n`
  );
}
