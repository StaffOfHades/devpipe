import { basename, join } from "node:path";
import { letPendingSignalArrive, RunInterruptedError } from "../platform/runInterruption.js";
import { formatStageBanner, formatStageDone, paint, type StagePosition } from "../platform/terminal.js";
import { devpipeHomeDirectory } from "../platform/worktree.js";
import { harvestObservations } from "../run/observations.js";
import { reviewMapChangedPaths, reviewMapReport } from "../specification/reviewMapReport.js";
import { changedSpecDocuments, lintSpecFolder, type SpecDocumentSnapshot, snapshotSpecDocuments } from "../specification/specLint.js";
import { formatStageLintReport } from "../specification/specLintReport.js";
import {
  canonicalPath,
  checkpointCommitSubject,
  collectHumanSpecEdits,
  commitAllRepositoryChanges,
  humanEditNotice,
  repositoryHeadSha,
  retirePreviousReview,
  setAsideStageLeftovers,
  uncommittedRepositoryEntries,
  upcomingReviewRoundNumber,
} from "../specification/specRepository.js";
import { runInteractiveStage } from "../stage/interactive.js";
import { runStage, type StageRunResult } from "../stage/stageSession.js";
import type { PipelineStageDefinition } from "../stage/stages.js";
import { readBaseCommitSha } from "./baseCommit.js";
import { stageOutputHaltReason } from "./gates.js";
import { type PipelineNodeName, stageDefinitionOfNode } from "./nodes.js";

export function stageRunsInteractively(stageDefinition: PipelineStageDefinition, interactiveEnabled: boolean): boolean {
  return interactiveEnabled && stageDefinition.interactive === true && process.stdin.isTTY === true;
}

// Where a stage runs and which checkout it belongs to: the worktree is where the session
// works, the checkout path is what runs.jsonl and observations.jsonl record as the repository.
export interface StageLocation {
  specDirectory: string;
  workingDirectory: string;
  repositoryPath: string;
}

// Every exit of a stage harvests its observations except a signal (decided 2026-12-01): the
// signal listener exits before any finally runs, and a RunInterruptedError thrown from a
// killed child is skipped here, so the next stage's harvest picks those lines up instead.
// Ctrl+C reaches the stage's child too, and the child's death can be read before devpipe's
// own signal: the catch gives that signal its turn, so the listener exits ahead of the harvest.
export async function runAgentNode(
  nodeName: PipelineNodeName,
  modelIdentifier: string,
  stagePrompt: string,
  stageLocation: StageLocation,
  stageResults: StageRunResult[],
  interactive = false,
  stagePosition?: StagePosition,
  loopBackNote?: string,
): Promise<string | undefined> {
  const { specDirectory, repositoryPath } = stageLocation;
  let stageInterrupted = false;
  const stageStartedAt = new Date();
  try {
    return await runAgentNodeStage(
      nodeName,
      modelIdentifier,
      stagePrompt,
      stageLocation,
      stageResults,
      interactive,
      stagePosition,
      loopBackNote,
    );
  } catch (stageError) {
    stageInterrupted = stageError instanceof RunInterruptedError;
    await letPendingSignalArrive();
    throw stageError;
  } finally {
    if (!stageInterrupted) {
      harvestObservations({
        workingFolder: specDirectory,
        specName: basename(specDirectory),
        stageName: nodeName,
        modelIdentifier,
        repositoryPath,
        attributeWritersByCheckpointCommits: true,
        stageStartedAt,
      });
    }
  }
}

async function runAgentNodeStage(
  nodeName: PipelineNodeName,
  modelIdentifier: string,
  stagePrompt: string,
  { specDirectory, workingDirectory }: StageLocation,
  stageResults: StageRunResult[],
  interactive: boolean,
  stagePosition: StagePosition | undefined,
  loopBackNote: string | undefined,
): Promise<string | undefined> {
  const stageDefinition = stageDefinitionOfNode(nodeName);
  const bannerNote = nodeName === "review" ? `round ${upcomingReviewRoundNumber(specDirectory)}` : loopBackNote;
  console.log(formatStageBanner(stageDefinition.stageName, modelIdentifier, interactive ? "ai+human" : "ai", stagePosition, bannerNote));
  const humanSpecEdits = collectHumanSpecEdits(specDirectory);
  if (humanSpecEdits) {
    const editedFiles = [...humanSpecEdits.changedFiles, ...(humanSpecEdits.unannouncedFiles ?? [])];
    console.log(`${paint("you", "green", "bold")} ${paint(`edited ${editedFiles.join(", ")}`, "green")}`);
  }
  const promptWithHumanEdits =
    humanSpecEdits && humanSpecEdits.changedFiles.length > 0 ? humanEditNotice(humanSpecEdits, specDirectory) + stagePrompt : stagePrompt;
  if (nodeName === "review") {
    const retiredReviewFileNames = retirePreviousReview(specDirectory);
    if (retiredReviewFileNames.length > 0) {
      console.log(paint(`review: previous round kept as ${retiredReviewFileNames.join(", ")}`, "dim"));
    }
  }
  const uncommittedEntriesBeforeStage = uncommittedRepositoryEntries(workingDirectory);
  const headShaBeforeStage = repositoryHeadSha(workingDirectory);
  const specDocumentsBeforeStage = snapshotSpecDocuments(specDirectory);
  const stageResult = interactive
    ? await runInteractiveStage(stageDefinition, modelIdentifier, promptWithHumanEdits, specDirectory, workingDirectory)
    : await runStage(stageDefinition, modelIdentifier, promptWithHumanEdits, specDirectory, workingDirectory);
  stageResults.push(stageResult);
  console.log(formatStageDone(stageResult.stageName, stageResult.costUsd, stageResult.numTurns, stageResult.durationMs));
  if (stageDefinition.writeScope === "repository") {
    commitAllRepositoryChanges(workingDirectory, checkpointCommitSubject(stageDefinition.stageName, "changes made via Bash"));
  } else if (canonicalPath(workingDirectory).startsWith(canonicalPath(devpipeHomeDirectory()))) {
    // Only in a run worktree, where every change is the run's: in a --no-worktree checkout
    // a file that appeared during the stage may be the human's own work in progress.
    const leftoverPaths = setAsideStageLeftovers(workingDirectory, specDirectory, stageDefinition.stageName, uncommittedEntriesBeforeStage);
    if (leftoverPaths.length > 0) {
      console.log(
        paint(
          `  ■ ${stageDefinition.stageName} changed the worktree — moved to ${join(specDirectory, "stage-leftovers")}, tree restored: ` +
            leftoverPaths.join(", "),
          "yellow",
        ),
      );
    }
  } else {
    const leftoverEntries = uncommittedRepositoryEntries(workingDirectory).filter(
      (statusEntry) => !uncommittedEntriesBeforeStage.includes(statusEntry),
    );
    if (leftoverEntries.length > 0) {
      console.log(
        paint(
          `  ■ ${stageDefinition.stageName} left uncommitted changes in the checkout — not committed, not pushed: ` +
            leftoverEntries.join(", "),
          "yellow",
        ),
      );
    }
  }
  console.log(stageEndFormatLintReport(specDirectory, specDocumentsBeforeStage));
  if (nodeName === "review") {
    console.log(
      reviewMapReport(specDirectory, () =>
        reviewMapChangedPaths(workingDirectory, readBaseCommitSha(specDirectory, workingDirectory), specDirectory),
      ),
    );
  }
  // A spec-folder stage has no business committing: a moved branch head means commits no
  // gate has seen, and only a human can say whether they stay.
  const headShaAfterStage = repositoryHeadSha(workingDirectory);
  if (stageDefinition.writeScope === "spec-folder" && headShaBeforeStage !== headShaAfterStage) {
    return (
      `${stageDefinition.stageName} moved the branch head (${headShaBeforeStage?.slice(0, 8)} → ${headShaAfterStage?.slice(0, 8)}) — ` +
      `inspect the commits, then keep them or git reset --hard ${headShaBeforeStage?.slice(0, 8)}`
    );
  }
  return stageOutputHaltReason(
    stageDefinition,
    stageResult.endedEarlySubtype,
    changedSpecDocuments(specDocumentsBeforeStage, specDirectory),
    specDirectory,
  );
}

// Print-only (specs/0020): the lint never gates, reroutes, or reaches a prompt or spec file;
// it moves the archive-time signal to the stage that caused the drift. The snapshot is taken
// after human edits are collected, so pre-stage edits are not attributed to the stage, while
// edits made inside an interactive session are — that session is joint work.
export function stageEndFormatLintReport(specDirectory: string, specDocumentsBeforeStage: SpecDocumentSnapshot): string {
  try {
    return formatStageLintReport(lintSpecFolder(specDirectory), changedSpecDocuments(specDocumentsBeforeStage, specDirectory));
  } catch (lintError) {
    return paint(`format: lint failed — ${lintError instanceof Error ? lintError.message : String(lintError)}`, "dim");
  }
}
