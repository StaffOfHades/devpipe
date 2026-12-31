import { basename, join } from "node:path";
import { paint } from "../platform/terminal.js";
import type { UsageLimitReachedError } from "../agent/claudeCli.js";
import { pipelineStages } from "../stage/stages.js";
import { requirementsRoutingStepName, type ComplexityTier } from "../routing/router.js";
import type { RequirementsRouting } from "../routing/tierResolution.js";
import { writeSpecFile } from "../specification/specRepository.js";
import { complexityFileName, validationFileName } from "../specification/specFileNames.js";
import type { PipelineNodeName } from "./nodes.js";

export function issueResumeFlagsOf(issueReference: string | undefined): string {
  return issueReference ? ` --issue ${issueReference}` : "";
}

// Threaded into every halt's printed resume command: flags that must survive a halt/resume
// cycle or the resumed run silently loses the issue link or reverts implement to the routed
// model. The escalation-approval halt uses the issue flags alone so its fresh
// --implement-model is the only one.
export function persistentResumeFlagsOf(issueReference: string | undefined, implementModelOverride: string | undefined): string {
  return issueResumeFlagsOf(issueReference) + (implementModelOverride ? ` --implement-model ${implementModelOverride}` : "");
}

export function haltPipeline(
  haltReason: string,
  detailLines: string[],
  specDirectory: string,
  resumeNode: PipelineNodeName,
  resumeFlags = "",
): string {
  return haltWithResumeCommand(haltReason, detailLines, specDirectory, resumeCommand(specDirectory, resumeFlags, `--from ${resumeNode}`));
}

export function haltWithResumeCommand(haltReason: string, detailLines: string[], specDirectory: string, resumeCommandText: string): string {
  console.log(`\n${paint(`■ HALT: ${haltReason}`, "yellow", "bold")}`);
  for (const detailLine of detailLines) console.log(detailLine);
  console.log(`\nResolve in ${specDirectory}, then resume with:\n  ${resumeCommandText}`);
  return `halt: ${haltReason}`;
}

// resumeTarget is `--from <node>`, or `--stages <list>` for a manual run.
export function resumeCommand(specDirectory: string, resumeFlags: string, resumeTarget: string): string {
  return `devpipe${resumeFlags} --spec ${basename(specDirectory)} ${resumeTarget}`;
}

export const usageLimitHaltDetail =
  "Resuming re-runs the halted stage from its start; any partial edits it made stay in place.";

export function haltManualStagesOnUsageLimit(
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

// specs/0047: every halt the transition table can reach goes through one of these kinds. A
// row selects the kind and supplies what differs between its sites; the interpreter supplies
// what the run knows at the halt (the decision, what the guard read, the flags in force).
interface HaltResumeTarget {
  // Absent: a gate's own resume node, else the node whose row halted.
  resumeNode?: PipelineNodeName;
  // Resumes as `--stages <listed stages from the halting node>` instead of `--from <node>`.
  resumesListedStages?: boolean;
}

// persistent: the run's threaded flags (plus --retry-context when a file is named);
// attempt: the flags that reproduce the halting node's own attempt (implement's model);
// implement-in-force: --retry-context and the implement model that just failed, so it names its file.
type HaltResumeFlags =
  | { resumeFlags?: "persistent" | "attempt"; retryContextFile?: string }
  | { resumeFlags: "implement-in-force"; retryContextFile: string };

interface GuardDetailHaltFields {
  // Appends what the guard read: the failure report, the VERDICT lines, the NEEDS-WEB lines.
  appendGuardDetailLines?: boolean;
}

interface ValidationReportHaltFields {
  // validation.md is rewritten with the report under this heading before the halt prints.
  validationReportHeading?: string;
}

interface NoHaltFields {}

// What a row writes beside each kind's name; a field another kind reads is a type error.
interface HaltFieldsByKind {
  gate: NoHaltFields;
  "stage-output": NoHaltFields;
  "loop-back-cap": GuardDetailHaltFields & ValidationReportHaltFields & { reasonPrefix?: string; offersRoundSkip?: boolean };
  "unreadable-record": GuardDetailHaltFields;
  "retry-implement": GuardDetailHaltFields & ValidationReportHaltFields & { haltReason: string };
  "escalation-approval": NoHaltFields;
  "requirements-routing": NoHaltFields;
}

export type TransitionHaltKind = keyof HaltFieldsByKind;

// Indexed through a mapped type so that several kinds read as a union of each kind's data,
// never as one object whose haltKind is the union.
export type TransitionHaltDataOf<Kinds extends TransitionHaltKind> = {
  [Kind in Kinds]: { haltKind: Kind } & HaltResumeTarget & HaltResumeFlags & HaltFieldsByKind[Kind];
}[Kinds];

export type TransitionHaltData = TransitionHaltDataOf<TransitionHaltKind>;

export interface TransitionHaltDecision {
  haltReason: string;
  detailLines: string[];
  resumeNode?: PipelineNodeName;
}

export interface TransitionResumeFlags {
  persistent: string;
  issue: string;
  attempt: (resumeNode: PipelineNodeName) => string;
  implementInForce: (retryContextFileName: string) => string;
}

export interface WebResearchRoundSkip {
  nodeAfterEmitter: PipelineNodeName;
  emitterExitHalt?: TransitionHaltDecision;
}

export interface EscalationApprovalStep {
  currentModelIdentifier: string;
  nextModelIdentifier: string;
  startingModelIdentifier: string;
  retryReason: string;
  retryContextFileName?: string;
}

interface GuardReading {
  guardDetailLines?: string[];
  failureReport?: string;
}

// What the interpreter hands each kind beside the row's data: the parts that kind reads.
export interface HaltSitePartsByKind {
  // Review's gate prints its own halt (reviewGate.ts) and hands the outcome; every other gate
  // hands its decision. Which one a guard produced is known only when the row is read.
  gate: { decision?: TransitionHaltDecision; printedHaltOutcome?: string };
  "stage-output": { decision: TransitionHaltDecision };
  "loop-back-cap": GuardReading & { decision: TransitionHaltDecision; roundSkip?: WebResearchRoundSkip };
  "unreadable-record": GuardReading & { decision: TransitionHaltDecision };
  "retry-implement": GuardReading;
  "escalation-approval": { escalation: EscalationApprovalStep };
  "requirements-routing": {
    requirementsRouting: { routing: Exclude<RequirementsRouting, { routing: "applied" }>; firstTier: ComplexityTier };
  };
}

export interface HaltSiteShared {
  specDirectory: string;
  haltNode: PipelineNodeName;
  resumeFlags: TransitionResumeFlags;
  listedStagesFrom: (node: PipelineNodeName) => string[];
}

type AnyHaltSite = HaltSiteShared & { haltData: TransitionHaltData };

export type TransitionHaltSite<Kinds extends TransitionHaltKind> = {
  [Kind in Kinds]: HaltSiteShared & { haltData: TransitionHaltDataOf<Kind> } & HaltSitePartsByKind[Kind];
}[Kinds];

// A halt kind reached without the part it reads is a wiring defect: it throws rather than
// print a halt with a hole in it.
function requiredPart<Part>(part: Part | undefined, partName: string, haltSite: AnyHaltSite): Part {
  if (part === undefined) throw new Error(`${haltSite.haltData.haltKind} halt at ${haltSite.haltNode} has no ${partName}`);
  return part;
}

function resumeTargetOf(haltSite: AnyHaltSite, resumeNode: PipelineNodeName): string {
  return haltSite.haltData.resumesListedStages ? `--stages ${haltSite.listedStagesFrom(resumeNode).join(",")}` : `--from ${resumeNode}`;
}

function resumeFlagsOf(haltSite: AnyHaltSite, resumeNode: PipelineNodeName): string {
  const { haltData, resumeFlags } = haltSite;
  if (haltData.resumeFlags === "attempt") return resumeFlags.attempt(resumeNode);
  if (haltData.resumeFlags === "implement-in-force") return resumeFlags.implementInForce(haltData.retryContextFile);
  return resumeFlags.persistent + (haltData.retryContextFile ? ` --retry-context ${haltData.retryContextFile}` : "");
}

function haltAt(haltSite: AnyHaltSite, haltReason: string, detailLines: string[], resumeNode: PipelineNodeName): string {
  const { specDirectory } = haltSite;
  return haltWithResumeCommand(
    haltReason,
    detailLines,
    specDirectory,
    resumeCommand(specDirectory, resumeFlagsOf(haltSite, resumeNode), resumeTargetOf(haltSite, resumeNode)),
  );
}

// Rewritten before the halt: the file otherwise still holds the previous report — the one
// the last implement run already addressed — and a --retry-context resume would feed the
// model stale failures.
function rewriteValidationReport(haltSite: TransitionHaltSite<"loop-back-cap" | "retry-implement">): void {
  const { validationReportHeading } = haltSite.haltData;
  if (validationReportHeading === undefined) return;
  const failureReport = requiredPart(haltSite.failureReport, "failure report", haltSite);
  writeSpecFile(haltSite.specDirectory, validationFileName, `${validationReportHeading}\n\n${failureReport}\n`);
}

function guardDetailLinesOf(haltSite: TransitionHaltSite<"loop-back-cap" | "unreadable-record" | "retry-implement">): string[] {
  return haltSite.haltData.appendGuardDetailLines ? (haltSite.guardDetailLines ?? []) : [];
}

// The NEEDS-WEB cap halt's way past the round is a resume after the emitter, which skips the
// emitter's exit gate: offered only when that gate would pass. Otherwise the gate's own lines
// are shown and only the printed resume, rerunning the emitter and so its gate, remains.
function webResearchRoundSkipLines(haltSite: TransitionHaltSite<"loop-back-cap">): string[] {
  const { haltNode: emitterNode, roundSkip } = haltSite;
  if (roundSkip === undefined) return [];
  const { nodeAfterEmitter, emitterExitHalt } = roundSkip;
  if (emitterExitHalt === undefined) {
    return [`To skip the round instead, resolve these lines by hand and resume --from ${nodeAfterEmitter}.`];
  }
  return [
    `Also ${emitterExitHalt.haltReason} — ${emitterNode}'s exit gate holds them, so resume ${emitterNode} as below, never past it:`,
    ...emitterExitHalt.detailLines,
  ];
}

// A node's entry or exit gate. Review's gate prints its own halt (reviewGate.ts), so its
// outcome passes through.
export function haltAtGate(haltSite: TransitionHaltSite<"gate">): string {
  if (haltSite.printedHaltOutcome !== undefined) return haltSite.printedHaltOutcome;
  const decision = requiredPart(haltSite.decision, "gate decision", haltSite);
  return haltAt(haltSite, decision.haltReason, decision.detailLines, decision.resumeNode ?? haltSite.haltNode);
}

export function haltOnStageOutput(haltSite: TransitionHaltSite<"stage-output">): string {
  return haltAt(haltSite, haltSite.decision.haltReason, [], haltSite.haltData.resumeNode ?? haltSite.haltNode);
}

export function haltAtLoopBackCap(haltSite: TransitionHaltSite<"loop-back-cap">): string {
  const { decision } = haltSite;
  rewriteValidationReport(haltSite);
  return haltAt(
    haltSite,
    `${haltSite.haltData.reasonPrefix ?? ""}${decision.haltReason}`,
    [...decision.detailLines, ...guardDetailLinesOf(haltSite), ...(haltSite.haltData.offersRoundSkip ? webResearchRoundSkipLines(haltSite) : [])],
    haltSite.haltData.resumeNode ?? haltSite.haltNode,
  );
}

export function haltOnUnreadableRecord(haltSite: TransitionHaltSite<"unreadable-record">): string {
  const { decision } = haltSite;
  return haltAt(haltSite, decision.haltReason, [...decision.detailLines, ...guardDetailLinesOf(haltSite)], haltSite.haltData.resumeNode ?? haltSite.haltNode);
}

export function haltForImplementRetry(haltSite: TransitionHaltSite<"retry-implement">): string {
  rewriteValidationReport(haltSite);
  return haltAt(
    haltSite,
    haltSite.haltData.haltReason,
    guardDetailLinesOf(haltSite),
    haltSite.haltData.resumeNode ?? haltSite.haltNode,
  );
}

export function haltForEscalationApproval(haltSite: TransitionHaltSite<"escalation-approval">): string {
  const { currentModelIdentifier, nextModelIdentifier, startingModelIdentifier, retryReason, retryContextFileName } = haltSite.escalation;
  const retryContextResumeFlag = retryContextFileName ? ` --retry-context ${retryContextFileName}` : "";
  return haltPipeline(
    `escalating implement to ${nextModelIdentifier} requires permission (${retryReason})`,
    [
      `Auto-escalation is capped at one rung above the starting model (${startingModelIdentifier}) and never enters fable on its own; the one same-model retry of this run is spent.`,
      `The resume command below approves the escalation. To decline it: set --implement-model ${currentModelIdentifier} to retry the current model, drop the flag to fall back to the routed model, or fix the failure by hand in the worktree and resume --from validate.`,
    ],
    haltSite.specDirectory,
    haltSite.haltData.resumeNode ?? haltSite.haltNode,
    `${haltSite.resumeFlags.issue}${retryContextResumeFlag} --implement-model ${nextModelIdentifier}`,
  );
}

// specs/0032: the second rating's halts resume at the node it ran ahead of. A failed answer has
// no fallback; a held one is approved by the printed resume command's --route-tier.
export function haltOnRequirementsRouting(haltSite: TransitionHaltSite<"requirements-routing">): string {
  const { specDirectory, haltNode } = haltSite;
  const { routing: requirementsRouting, firstTier } = haltSite.requirementsRouting;
  const resumeFlags = resumeFlagsOf(haltSite, haltNode);
  const resumeTarget = resumeTargetOf(haltSite, haltNode);
  if (requirementsRouting.routing === "failed") {
    return haltWithResumeCommand(
      requirementsRouting.haltReason,
      [
        "No fallback tier applies to the second rating. Resuming asks the router again; to keep the first " +
          `tier without asking, edit ${join(specDirectory, complexityFileName)} (any hand edit binds) and resume.`,
      ],
      specDirectory,
      resumeCommand(specDirectory, resumeFlags, resumeTarget),
    );
  }
  const secondTier = requirementsRouting.decision.complexityTier;
  return haltWithResumeCommand(
    `route tier jump ${firstTier} → ${secondTier} needs approval`,
    [
      `The second rating, on requirements.md, is two rungs from the first; the run moves one rung on its own, never two.`,
      `The resume command below approves ${secondTier}. To keep ${firstTier} instead:`,
      `  ${resumeCommand(specDirectory, `${resumeFlags} --route-tier ${firstTier}`, resumeTarget)}`,
      `Resuming without --route-tier keeps ${firstTier} too, and editing line 1 of complexity.md sets any tier; none of these re-rates.`,
    ],
    specDirectory,
    resumeCommand(specDirectory, `${resumeFlags} --route-tier ${secondTier}`, resumeTarget),
  );
}
