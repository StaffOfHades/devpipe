import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gitRawOutput } from "../platform/git.js";
import { countTddMarkers, strayNodeTodoLineNumbers } from "./tddMarkers.js";
import { isTddStubPath } from "./tddPaths.js";

// tdd's file record is its own checkpoint commits (hooks.ts names them), so it survives
// resume and needs no spec file; the unmark commit closes a round.
const tddCheckpointSubjectPrefix = "agent(tdd): checkpoint ";
export const tddUnmarkCommitSubject = "devpipe(tdd): unmark tdd tests";

export function addedLineNumbersOfDiff(unifiedDiffText: string): Set<number> {
  const addedLineNumbers = new Set<number>();
  for (const hunkHeader of unifiedDiffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const firstLine = Number(hunkHeader[1]);
    const lineCount = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
    for (let lineNumber = firstLine; lineNumber < firstLine + lineCount; lineNumber += 1) addedLineNumbers.add(lineNumber);
  }
  return addedLineNumbers;
}

function git(repositoryDirectory: string, gitArguments: string[]): string {
  return gitRawOutput(repositoryDirectory, ["-c", "core.quotePath=false", ...gitArguments]);
}

export function fileAtCommit(repositoryDirectory: string, commitSha: string, relativePath: string): string | undefined {
  try {
    return git(repositoryDirectory, ["show", `${commitSha}:${relativePath}`]);
  } catch {
    return undefined;
  }
}

export function workingTreeFile(repositoryDirectory: string, relativePath: string): string | undefined {
  const filePath = join(repositoryDirectory, relativePath);
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : undefined;
}

// Lines added since the commit, read against the working tree: a human's uncommitted hand fix
// to a tdd test is part of what the check judges.
export function addedLinesSince(repositoryDirectory: string, sinceSha: string, relativePath: string): Set<number> {
  return addedLineNumbersOfDiff(git(repositoryDirectory, ["diff", "-U0", "--no-color", "--no-ext-diff", sinceSha, "--", relativePath]));
}

interface RepositoryCommit {
  sha: string;
  subject: string;
  changedPaths: string[];
}

export interface TddRecord {
  // Parent of tdd's first checkpoint: what "tdd's markers" and "tdd created" are measured against.
  preTddSha: string;
  filePaths: string[];
  // A round is tdd's checkpoints after the last unmark commit; a tdd rerun opens a new one.
  roundBaseSha: string;
  roundFilePaths: string[];
  unmarkCommitSha: string | undefined;
}

function commitsSinceBase(repositoryDirectory: string, baseCommitSha: string): RepositoryCommit[] {
  return git(repositoryDirectory, ["log", "--reverse", "--no-renames", "--format=%x01%H%x02%s", "--name-only", `${baseCommitSha}..HEAD`])
    .split("\x01")
    .filter((commitChunk) => commitChunk.trim() !== "")
    .map((commitChunk) => {
      const [headerLine, ...pathLines] = commitChunk.split("\n");
      const [sha, subject] = headerLine.split("\x02");
      return { sha, subject, changedPaths: pathLines.filter((pathLine) => pathLine.trim() !== "") };
    });
}

const uniquePaths = (commits: RepositoryCommit[]) => [...new Set(commits.flatMap((commit) => commit.changedPaths))];

export function readTddRecord(repositoryDirectory: string, baseCommitSha: string | undefined): TddRecord | undefined {
  if (baseCommitSha === undefined) return undefined;
  let commits: RepositoryCommit[];
  try {
    commits = commitsSinceBase(repositoryDirectory, baseCommitSha);
  } catch {
    return undefined;
  }
  const isCheckpoint = (commit: RepositoryCommit) => commit.subject.startsWith(tddCheckpointSubjectPrefix);
  const checkpointCommits = commits.filter(isCheckpoint);
  if (checkpointCommits.length === 0) return undefined;
  const lastUnmarkIndex = commits.map((commit) => commit.subject).lastIndexOf(tddUnmarkCommitSubject);
  const roundCheckpointCommits = commits.slice(lastUnmarkIndex + 1).filter(isCheckpoint);
  const parentOf = (commitSha: string) => git(repositoryDirectory, ["rev-parse", `${commitSha}^`]).trim();
  const preTddSha = parentOf(checkpointCommits[0].sha);
  return {
    preTddSha,
    filePaths: uniquePaths(checkpointCommits),
    roundBaseSha: roundCheckpointCommits.length > 0 ? parentOf(roundCheckpointCommits[0].sha) : preTddSha,
    roundFilePaths: uniquePaths(roundCheckpointCommits),
    unmarkCommitSha: roundCheckpointCommits.length === 0 ? commits[lastUnmarkIndex].sha : undefined,
  };
}

// AC2b, after implement: a marker tdd added that still stands, or a placeholder tdd created
// that still exists, fails validate like a failing test.
export function tddValidationFailures(repositoryDirectory: string, baseCommitSha: string | undefined): string[] {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord) return [];
  const failures: string[] = [];
  for (const relativePath of tddRecord.filePaths) {
    const currentText = workingTreeFile(repositoryDirectory, relativePath);
    const preTddText = fileAtCommit(repositoryDirectory, tddRecord.preTddSha, relativePath);
    if (isTddStubPath(relativePath)) {
      if (currentText !== undefined && preTddText === undefined) {
        failures.push(`FAILED: tdd placeholder still exists — ${relativePath} (replace it with real code at the real path and delete it)`);
      }
      continue;
    }
    if (currentText === undefined) continue;
    const remainingMarkers = countTddMarkers(currentText, relativePath) - countTddMarkers(preTddText ?? "", relativePath);
    if (remainingMarkers > 0) failures.push(`FAILED: ${remainingMarkers} tdd expected-failure marker(s) remain in ${relativePath}`);
    const strayLineNumbers = strayNodeTodoLineNumbers(
      currentText,
      relativePath,
      addedLinesSince(repositoryDirectory, tddRecord.preTddSha, relativePath),
    );
    if (strayLineNumbers.length > 0) {
      failures.push(
        `FAILED: { todo: true } outside a test declaration remains in ${relativePath} (line ${strayLineNumbers.join(", ")}) — remove the marker; spell test data of that shape another way`,
      );
    }
  }
  return failures;
}

// Existing test files in which tdd changed or removed lines that were there before it. A marker
// added to an existing declaration and stripped again nets to nothing, so what counts here is
// what tdd rewrote: the reviewer is told, because a loosened assertion looks like any other edit.
export function existingTestFilesChangedByTdd(repositoryDirectory: string, baseCommitSha: string | undefined): string[] {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord?.unmarkCommitSha) return [];
  const tddTestPaths = tddRecord.filePaths.filter((relativePath) => !isTddStubPath(relativePath));
  if (tddTestPaths.length === 0) return [];
  return git(repositoryDirectory, [
    "diff",
    "--numstat",
    "--no-renames",
    tddRecord.preTddSha,
    tddRecord.unmarkCommitSha,
    "--",
    ...tddTestPaths,
  ])
    .split("\n")
    .flatMap((numstatLine) => {
      const [, removedLineCount, changedPath] = numstatLine.split("\t");
      return changedPath !== undefined && Number(removedLineCount) > 0 ? [changedPath] : [];
    });
}

export function tddFilesChangedSinceUnmark(repositoryDirectory: string, baseCommitSha: string | undefined): string[] {
  const tddRecord = readTddRecord(repositoryDirectory, baseCommitSha);
  if (!tddRecord?.unmarkCommitSha) return [];
  const tddTestPaths = tddRecord.filePaths.filter((relativePath) => !isTddStubPath(relativePath));
  if (tddTestPaths.length === 0) return [];
  return git(repositoryDirectory, ["diff", "--name-only", tddRecord.unmarkCommitSha, "--", ...tddTestPaths])
    .split("\n")
    .filter((changedPath) => changedPath !== "");
}
