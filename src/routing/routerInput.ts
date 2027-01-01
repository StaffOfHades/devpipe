import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  issueExtrasFileName,
  issueFileName,
  requirementsFileName,
  ticketSummaryFileName,
} from "../specification/specFileNames.js";
import { childTicketSections, issueTaskDescription, trackerTicketMarkdown, type TrackerTicket } from "../tracker/tracker.js";
import type { ComplexityTier } from "./router.js";

// Level 1: the task text alone (runs without --issue, review, tickets). Level 2: the task
// text plus the ticket as recorded in issue.md (specs/0022). Level 3: requirements.md beside
// the first rating, the second pass after plan's gate (specs/0032).
const contextLevels = [1, 2, 3] as const;

export type ContextLevel = (typeof contextLevels)[number];

const contextSufficiencies = ["not-enough", "enough", "too-much"] as const;

export type ContextSufficiency = (typeof contextSufficiencies)[number];

export const routerTicketCharacterCap = 20000;

// The why is the router's own free text; a runaway line must not bloat complexity.md
// or every run-log line after it.
const contextWhyCharacterCap = 500;

// What a level-2 rating read (specs/0031): the summary when one was written, else the record —
// issue.md, followed by issue-extras.md's child sections when the ticket has any.
const recordWithChildTicketsRatedName = `${issueFileName} + ${issueExtrasFileName}` as const;
export type TicketFileName = typeof ticketSummaryFileName | typeof issueFileName | typeof recordWithChildTicketsRatedName;
export type RatedFileName = TicketFileName | typeof requirementsFileName;

// Level 1 carries no ratedFileName key, so its input stays byte-identical to before 0031.
export interface TaskRouterInput {
  taskText: string;
  ticketMarkdown?: string;
  givenContextLevel: 1 | 2;
  ratedFileName?: TicketFileName;
}

// The second pass never sees the task or the ticket: requirements.md is their refined record.
export interface RequirementsRouterInput {
  requirementsMarkdown: string;
  firstTier: ComplexityTier;
  givenContextLevel: 3;
  ratedFileName: typeof requirementsFileName;
}

export type RouterInput = TaskRouterInput | RequirementsRouterInput;

export interface RouterSelfReport {
  judgedContextLevel: ContextLevel | null;
  contextSufficiency: ContextSufficiency | null;
  contextWhy: string | null;
}

// A pin or a recorded complexity.md: no input was sent and nothing was judged.
export interface UnratedRoutingDecision {
  complexityTier: ComplexityTier;
  source: "pinned" | "recorded";
  givenContextLevel: null;
  ratedFileName: null;
  selfReport: null;
}

// The router was asked this run. ratedFileName is null on a level-1 rating: no file was read.
export interface RatedRoutingDecision {
  complexityTier: ComplexityTier;
  source: "routed";
  givenContextLevel: ContextLevel;
  ratedFileName: RatedFileName | null;
  selfReport: RouterSelfReport;
}

export type RoutingDecision = UnratedRoutingDecision | RatedRoutingDecision;
export type RoutingSource = RoutingDecision["source"];

export function levelOneRouterInput(taskText: string): TaskRouterInput {
  return { taskText, givenContextLevel: 1 };
}

// The cap applies to the ticket only: the task text is the pointer plus any extra
// instructions, bounded by the command line, and capping it would change level 1 inputs.
export function composeRouterInput(
  taskText: string,
  ticketMarkdown: string,
  ratedFileName: TicketFileName = issueFileName,
): TaskRouterInput {
  if (ticketMarkdown.trim() === "") return levelOneRouterInput(taskText);
  return { taskText, ticketMarkdown: ticketMarkdown.slice(0, routerTicketCharacterCap), givenContextLevel: 2, ratedFileName };
}

function specFileText(specDirectory: string, fileName: string): string {
  const filePath = join(specDirectory, fileName);
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
}

// Without a summary the two files together stay under the 10000-character summary trigger on a
// fresh run, so the router reads issue.md and the child tickets in full; linked tickets keep only
// their relation lines in issue.md. issue.md comes first, so the 20000-char head keeps the ticket
// itself when a failed summary leaves a longer record (owner, 2026-12-07).
export function recordRouterInput(taskText: string, issueMarkdown: string, issueExtrasMarkdown: string): TaskRouterInput {
  const childTicketsMarkdown = childTicketSections(issueExtrasMarkdown);
  if (issueMarkdown.trim() === "" || childTicketsMarkdown.trim() === "") return composeRouterInput(taskText, issueMarkdown);
  return composeRouterInput(taskText, `${issueMarkdown.trimEnd()}\n\n${childTicketsMarkdown}`, recordWithChildTicketsRatedName);
}

// Reads the spec folder rather than taking the fetched ticket, so a fresh --issue run and a
// forced re-rating on resume (where nothing was fetched) rate the same text. A non-blank
// issue-summary.md wins over the record (specs/0031 AC5b); the summary is input, issue.md the record.
export function routerInputForRun(taskText: string, specDirectory: string): TaskRouterInput {
  const summaryText = specFileText(specDirectory, ticketSummaryFileName);
  if (summaryText.trim() !== "") return composeRouterInput(taskText, summaryText, ticketSummaryFileName);
  return recordRouterInput(taskText, specFileText(specDirectory, issueFileName), specFileText(specDirectory, issueExtrasFileName));
}

export function routerInputForTicket(trackerTicket: TrackerTicket, extraInstructions: string): TaskRouterInput {
  return composeRouterInput(
    issueTaskDescription(trackerTicket, extraInstructions),
    trackerTicketMarkdown(trackerTicket),
  );
}

// The cap is the ticket's: a requirements document longer than a ticket is already a deep job.
export function requirementsRouterInput(requirementsMarkdown: string, firstTier: ComplexityTier): RequirementsRouterInput {
  return {
    requirementsMarkdown: requirementsMarkdown.slice(0, routerTicketCharacterCap),
    firstTier,
    givenContextLevel: 3,
    ratedFileName: requirementsFileName,
  };
}

export function renderRouterPrompt(routerInput: RouterInput): string {
  if (routerInput.givenContextLevel === 3) {
    return `First rating: ${routerInput.firstTier}\n\nRequirements:\n${routerInput.requirementsMarkdown}`;
  }
  const taskSection = `Task: ${routerInput.taskText}`;
  if (routerInput.ticketMarkdown === undefined) return taskSection;
  const ticketLabel = routerInput.ratedFileName === ticketSummaryFileName ? "Ticket summary" : "Ticket";
  return `${taskSection}\n\n${ticketLabel}:\n${routerInput.ticketMarkdown}`;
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
  const levelMatch = levelValue === undefined ? null : /^[*_]*([123])\b[*_]*\s*(?:[—–:|-]+\s*)?(.*)$/.exec(levelValue);
  const contextWhy = levelMatch?.[2].trim().slice(0, contextWhyCharacterCap) || null;

  const sufficiencyValue = reportLineValue(answerText, "CONTEXT-SUFFICIENCY")?.toLowerCase();
  const sufficiencyMatch =
    sufficiencyValue === undefined ? null : /^[*_]*(not[-\s_]enough|too[-\s_]much|enough)\b/.exec(sufficiencyValue);

  return {
    judgedContextLevel: contextLevels.find((contextLevel) => contextLevel === Number(levelMatch?.[1])) ?? null,
    contextSufficiency: contextSufficiencies.find((sufficiency) => sufficiency === sufficiencyMatch?.[1].replace(/[\s_]/, "-")) ?? null,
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
// report lines below it never affect resume or a human's tier override. Line 1 is always the
// tier in force; with two ratings (specs/0032) the second's block comes before the first's.
export function complexityRecordText(routingDecision: RoutingDecision): string {
  const tierLine = `COMPLEXITY: ${routingDecision.complexityTier}\n`;
  if (routingDecision.source === "pinned") return `${tierLine}${pinnedSourceLine}\n`;
  if (routingDecision.source !== "routed") return tierLine;
  return tierLine + ratingReportLines(routingDecision);
}

const pinnedSourceLine = "Source: pinned";

function ratingReportLines(routingDecision: RatedRoutingDecision): string {
  const selfReport = routingDecision.selfReport;
  const judgedLevelText =
    selfReport.judgedContextLevel === null
      ? "unreported"
      : `${selfReport.judgedContextLevel}${selfReport.contextWhy ? ` — ${selfReport.contextWhy}` : ""}`;
  return (
    `Given context level: ${routingDecision.givenContextLevel}\n` +
    (routingDecision.ratedFileName ? `Rated file: ${routingDecision.ratedFileName}\n` : "") +
    `Judged context level: ${judgedLevelText}\n` +
    `Context sufficiency: ${selfReport.contextSufficiency ?? "unreported"}\n`
  );
}

// The first rating's block is the first-only record as it stands, its tier line renamed: on a
// resume the first rating was never in memory, and its report lines are copied, not rebuilt.
// A held rating leaves line 1 at the first tier: nothing moved two rungs without the human.
export function twoRatingRecordText(
  secondDecision: RatedRoutingDecision,
  firstOnlyRecordText: string,
  heldFromTier?: ComplexityTier,
): string {
  const effectiveTier = heldFromTier ?? secondDecision.complexityTier;
  const secondRatingState = heldFromTier ? `held: two rungs from ${heldFromTier}` : "applied";
  return (
    `COMPLEXITY: ${effectiveTier}\n\n` +
    `Second rating: ${secondDecision.complexityTier} — ${secondRatingState}\n` +
    ratingReportLines(secondDecision) +
    `\n${firstOnlyRecordText.replace(/^COMPLEXITY:/m, "First rating:").trimEnd()}\n`
  );
}

// Once a second rating is recorded — applied or held — or the tier was pinned, no router call
// may happen on this folder again; deleting complexity.md is how a human asks for one.
export function complexityRecordSettlesRouting(recordText: string): boolean {
  return /^Second rating:/m.test(recordText) || new RegExp(`^${pinnedSourceLine}$`, "m").test(recordText);
}

export function heldSecondRatingTier(recordText: string): string | undefined {
  return /^Second rating: (\S+) — held\b/m.exec(recordText)?.[1];
}

export function recordedFirstRatingTier(recordText: string): string | undefined {
  return /^First rating: (\S+)$/m.exec(recordText)?.[1];
}

// --route-tier (specs/0032 AC6a) answers a held halt: line 1 takes the named tier and the
// approval is appended, so the file alone explains the tier on every later resume.
export function approvedRouteTierRecordText(recordText: string, approvedTier: ComplexityTier): string {
  const withoutEarlierApproval = recordText.replace(/^Approved tier: .*\n?/gm, "").trimEnd();
  return `${withoutEarlierApproval.replace(/^COMPLEXITY:.*$/m, `COMPLEXITY: ${approvedTier}`)}\nApproved tier: ${approvedTier} (--route-tier)\n`;
}
