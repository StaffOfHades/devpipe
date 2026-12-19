import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PipelineStageDefinition, StageName } from "../stage/stages.js";
import { confirmTddTestsRed } from "../tdd/tddRedCheck.js";
import { detectTestFrameworks } from "../tdd/testFrameworks.js";
import { readTddRecord } from "../tdd/tddRecord.js";
import { paint } from "../platform/terminal.js";
import { readSpecArtifact } from "../specification/specRepository.js";
import {
  complexityFileName,
  implementationNotesFileName,
  requirementsFileName,
  researchFileName,
  solutionFileName,
  tddPlanFileName,
} from "../specification/specFileNames.js";
import {
  carriesSecondGateMarker,
  extractMarkerLines,
  extractUnresolvedMarkerLines,
  formatUnresolvedMarkerLines,
  markerLinePattern,
  secondMarkerHint,
} from "../specification/specMarkers.js";
import type { PipelineNodeName } from "./nodes.js";
import { tddBaseCommitSha } from "./baseCommit.js";
import { readValidationConfig, runValidationCommands } from "./validation.js";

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

function solutionIsDecided(solutionDocument: string): boolean {
  return extractMarkerLines(solutionDocument, "DECIDED:").some((decidedLine) =>
    decidedLine.toLowerCase().includes("solution"),
  );
}

// The decision is in the file and one edit away from counting: named, so the halt is not
// taken for a solution stage that decided nothing.
function solutionDecisionLinesWithSecondMarker(solutionDocument: string): string[] {
  const decidedLinePattern = markerLinePattern("DECIDED:");
  return solutionDocument.split("\n").flatMap((line, lineIndex) => {
    const lineText = line.trim();
    const isDroppedSolutionDecision =
      decidedLinePattern.test(lineText) && lineText.toLowerCase().includes("solution") && carriesSecondGateMarker(lineText);
    return isDroppedSolutionDecision ? [`${solutionFileName}:${lineIndex + 1}  ${lineText}`] : [];
  });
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
    const decisionLinesWithSecondMarker = solutionDecisionLinesWithSecondMarker(solutionDocument);
    if (decisionLinesWithSecondMarker.length > 0) {
      return {
        haltReason: "solution.md's DECIDED: solution line carries a second marker",
        detailLines: [...decisionLinesWithSecondMarker, `  ${secondMarkerHint}`],
        resumeNode: "tdd",
      };
    }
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

export function planExitHaltDecision(specDirectory: string): NodeHaltDecision | undefined {
  const openQuestionLines = formatUnresolvedMarkerLines(requirementsFileName, readSpecArtifact(specDirectory, requirementsFileName), "OPEN:");
  if (openQuestionLines.length === 0) return undefined;
  return { haltReason: "open questions in requirements.md", detailLines: openQuestionLines, resumeNode: "research" };
}

type NodeGate = (workingDirectory: string, specDirectory: string) => NodeHaltDecision | undefined;

// The gates a node carries on every path through it. The transition loop and a --stages list
// both read this table, so a hand-picked list picks stages, never gates. Review's gate is
// reviewGateBeforeVerdictEdge and implement's second one is the validate node: each loop
// follows those with its own edge (retry and escalate, or halt).
const nodeGates: Partial<Record<StageName, { entry?: NodeGate; exit?: NodeGate }>> = {
  plan: { exit: (_workingDirectory, specDirectory) => planExitHaltDecision(specDirectory) },
  solution: { exit: (_workingDirectory, specDirectory) => solutionGateHaltDecision(specDirectory) },
  tdd: { entry: tddEntryHaltDecision, exit: tddExitHaltDecision },
  implement: {
    entry: implementEntryHaltDecision,
    exit: (_workingDirectory, specDirectory) => implementExitHaltDecision(specDirectory),
  },
};

type GatedNodeName = StageName | PipelineNodeName;

export function nodeEntryHaltDecision(nodeName: GatedNodeName, workingDirectory: string, specDirectory: string): NodeHaltDecision | undefined {
  return nodeName === "validate" ? undefined : nodeGates[nodeName]?.entry?.(workingDirectory, specDirectory);
}

// Read after the node's NEEDS-WEB round, so a question web-research answered never halts.
export function nodeExitHaltDecision(nodeName: GatedNodeName, workingDirectory: string, specDirectory: string): NodeHaltDecision | undefined {
  return nodeName === "validate" ? undefined : nodeGates[nodeName]?.exit?.(workingDirectory, specDirectory);
}

// Only plan and research may ask for web research, each in its own output document.
export const webQuestionDocuments: Partial<Record<GatedNodeName, string>> = { plan: requirementsFileName, research: researchFileName };

export function unansweredWebQuestions(nodeName: GatedNodeName, specDirectory: string): string[] {
  const documentFileName = webQuestionDocuments[nodeName];
  if (documentFileName === undefined) return [];
  return extractUnresolvedMarkerLines(readSpecArtifact(specDirectory, documentFileName), "NEEDS-WEB:");
}

// NEEDS-WEB is an edge, not a gate: a question left after its one round does not halt. It is
// named where it stays, with the hint, since a second marker on the question or on its DECIDED:
// line keeps it unanswered — and paying for a round — on every later run of the stage.
export function unansweredWebQuestionReportLines(nodeName: GatedNodeName, specDirectory: string): string[] {
  const documentFileName = webQuestionDocuments[nodeName];
  if (documentFileName === undefined) return [];
  return formatUnresolvedMarkerLines(documentFileName, readSpecArtifact(specDirectory, documentFileName), "NEEDS-WEB:");
}
