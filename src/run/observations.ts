import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseJsonRecord, stringField, type UnknownRecord } from "../platform/narrowing.js";
import { archiveRootForRepository, worktreesRootForRepository } from "../platform/worktree.js";
import { observationsFileName } from "../specification/specFileNames.js";
import { commitSpecFile, specsDirectoryName, stageNameOfCheckpointCommit } from "../specification/specRepository.js";

// The global observations log (specs/0028): append-only JSONL, and this module is its one
// writer and its one reader, as runLog.ts is for runs.jsonl. A filed mark is a new line, so
// no line is ever rewritten; the reader folds marks over entries.
export const humanWriterName = "human";

export interface ObservationLogEntry {
  kind: "observation";
  id: string;
  date: string;
  spec: string | null;
  stage: string;
  model: string | null;
  repository: string;
  text: string;
}

export interface ObservationFiledMark {
  kind: "filed";
  id: string;
  issueRef: string;
  date: string;
}

export interface Observation extends ObservationLogEntry {
  filedIssueRef: string | null;
}

export interface HarvestObservationsOptions {
  workingFolder: string;
  specName: string;
  stageName: string;
  modelIdentifier: string;
  repositoryPath: string;
  // True in a spec repository, where checkpoint commits say who wrote each line; false for
  // tickets and standalone review, whose folder has no history and one stage writing to it.
  attributeWritersByCheckpointCommits: boolean;
  // With attribution, a line this stage's name wrote before this moment came from an earlier
  // attempt (an interrupted one, or one before a resume with another model), so its model is
  // unknown and logged as null rather than stamped with this attempt's model.
  stageStartedAt?: Date;
}

export function observationsLogFilePath(): string {
  return process.env.DEVPIPE_OBSERVATIONS_LOG ?? join(homedir(), ".devpipe", "observations.jsonl");
}

// A failed write never fails a run (same rule as the run log, specs/0005); the caller learns
// of it only through the return value, which observe turns into its exit code.
function appendObservationsLogLines(logLines: (ObservationLogEntry | ObservationFiledMark)[]): boolean {
  if (logLines.length === 0) return true;
  const logFilePath = observationsLogFilePath();
  try {
    mkdirSync(dirname(logFilePath), { recursive: true });
    appendFileSync(logFilePath, logLines.map((logLine) => `${JSON.stringify(logLine)}\n`).join(""));
    return true;
  } catch (appendError) {
    const failureMessage = appendError instanceof Error ? appendError.message : String(appendError);
    console.log(`observations: failed to append to ${logFilePath} — ${failureMessage}`);
    return false;
  }
}

// undefined for a line of another kind or one missing a field: folded in, an entry without an
// id or a mark without an issue would corrupt the listing of every other entry.
function observationLogLineOf(parsedLine: UnknownRecord): ObservationLogEntry | ObservationFiledMark | undefined {
  const id = stringField(parsedLine, "id");
  const date = stringField(parsedLine, "date");
  if (id === undefined || date === undefined) return undefined;
  if (parsedLine.kind === "filed") {
    const issueRef = stringField(parsedLine, "issueRef");
    return issueRef === undefined ? undefined : { kind: "filed", id, issueRef, date };
  }
  if (parsedLine.kind !== "observation") return undefined;
  const stage = stringField(parsedLine, "stage");
  const repository = stringField(parsedLine, "repository");
  const text = stringField(parsedLine, "text");
  if (stage === undefined || repository === undefined || text === undefined) return undefined;
  return {
    kind: "observation",
    id,
    date,
    spec: stringField(parsedLine, "spec") ?? null,
    stage,
    model: stringField(parsedLine, "model") ?? null,
    repository,
    text,
  };
}

function readObservationsLogLines(): (ObservationLogEntry | ObservationFiledMark)[] {
  const logFilePath = observationsLogFilePath();
  if (!existsSync(logFilePath)) return [];
  const logLines: (ObservationLogEntry | ObservationFiledMark)[] = [];
  for (const rawLine of readFileSync(logFilePath, "utf8").split("\n")) {
    if (rawLine.trim() === "") continue;
    try {
      const logLine = observationLogLineOf(parseJsonRecord(rawLine));
      if (logLine !== undefined) logLines.push(logLine);
    } catch {
      // A torn or hand-mangled line is skipped rather than hiding every other entry.
    }
  }
  return logLines;
}

export function readObservations(): Observation[] {
  const observations: Observation[] = [];
  const observationById = new Map<string, Observation>();
  for (const logLine of readObservationsLogLines()) {
    if (logLine.kind === "observation") {
      const observation: Observation = { ...logLine, filedIssueRef: null };
      observations.push(observation);
      observationById.set(observation.id, observation);
    } else {
      const filedObservation = observationById.get(logLine.id);
      if (filedObservation) filedObservation.filedIssueRef = logLine.issueRef;
    }
  }
  return observations;
}

// A content id, so a harvest in any later process recomputes it and the log itself is the
// dedupe state (resume included). The ordinal tells identical lines apart; a line edited in
// place is a new entry, an accepted limit of storing text verbatim.
function observationId(repositoryPath: string, specName: string | null, text: string, ordinal: number): string {
  return createHash("sha256")
    .update(JSON.stringify([repositoryPath, specName, text, ordinal]))
    .digest("hex")
    .slice(0, 10);
}

interface ObservationLine {
  text: string;
  ordinal: number;
  fileLineIndex: number;
}

// Every non-blank line is an entry, stored verbatim (a leading bullet kept): the skill's
// template is guidance, never a format code parses.
function observationLinesOf(fileText: string): ObservationLine[] {
  const ordinalByText = new Map<string, number>();
  const observationLines: ObservationLine[] = [];
  fileText.split("\n").forEach((rawLine, fileLineIndex) => {
    const text = rawLine.replace(/\r$/, "");
    if (text.trim() === "") return;
    const ordinal = (ordinalByText.get(text) ?? 0) + 1;
    ordinalByText.set(text, ordinal);
    observationLines.push({ text, ordinal, fileLineIndex });
  });
  return observationLines;
}

interface LineCommit {
  subject: string;
  committedAtSeconds: number;
}

// The commit behind each line of the working-tree file, by file line index. A line not yet
// committed blames to the all-zero commit; a file never committed makes blame fail. Both leave
// the line with no checkpoint subject, so it reads as human (principle 6: whatever is
// uncommitted at a stage boundary is a human edit).
function blameLineCommits(workingFolder: string): LineCommit[] {
  let blameOutput: string;
  try {
    blameOutput = execFileSync("git", ["blame", "--line-porcelain", "--", observationsFileName], {
      cwd: workingFolder,
      stdio: "pipe",
      maxBuffer: 16 * 1024 * 1024,
    }).toString();
  } catch {
    return [];
  }
  const lineCommits: LineCommit[] = [];
  let currentSubject = "";
  let currentCommittedAtSeconds = 0;
  for (const blameLine of blameOutput.split("\n")) {
    if (blameLine.startsWith("summary ")) currentSubject = blameLine.slice("summary ".length);
    else if (blameLine.startsWith("committer-time ")) currentCommittedAtSeconds = Number(blameLine.slice("committer-time ".length));
    else if (blameLine.startsWith("\t")) lineCommits.push({ subject: currentSubject, committedAtSeconds: currentCommittedAtSeconds });
  }
  return lineCommits;
}

export function harvestObservations(harvestOptions: HarvestObservationsOptions): void {
  const { workingFolder, specName, stageName, modelIdentifier, repositoryPath, attributeWritersByCheckpointCommits, stageStartedAt } =
    harvestOptions;
  // Commit times have whole-second resolution, so a checkpoint in the stage's first second
  // must still count as this attempt's.
  const stageStartedAtSeconds = stageStartedAt === undefined ? undefined : Math.floor(stageStartedAt.getTime() / 1000);
  try {
    const observationsFilePath = join(workingFolder, observationsFileName);
    if (!existsSync(observationsFilePath)) return;
    const observationLines = observationLinesOf(readFileSync(observationsFilePath, "utf8"));
    if (observationLines.length === 0) return;
    const loggedIds = new Set(readObservations().map((observation) => observation.id));
    const newObservationLines = observationLines
      .map((observationLine) => ({
        ...observationLine,
        id: observationId(repositoryPath, specName, observationLine.text, observationLine.ordinal),
      }))
      .filter((observationLine) => !loggedIds.has(observationLine.id));
    if (newObservationLines.length === 0) return;
    const lineCommits =
      attributeWritersByCheckpointCommits && existsSync(join(workingFolder, ".git")) ? blameLineCommits(workingFolder) : undefined;
    const harvestedAt = new Date().toISOString();
    appendObservationsLogLines(
      newObservationLines.map((observationLine): ObservationLogEntry => {
        const lineCommit = lineCommits?.[observationLine.fileLineIndex];
        const writerName =
          lineCommits === undefined ? stageName : (stageNameOfCheckpointCommit(lineCommit?.subject ?? "") ?? humanWriterName);
        const writtenByThisAttempt =
          writerName === stageName &&
          (lineCommit === undefined || stageStartedAtSeconds === undefined || lineCommit.committedAtSeconds >= stageStartedAtSeconds);
        return {
          kind: "observation",
          id: observationLine.id,
          date: harvestedAt,
          spec: specName,
          stage: writerName,
          model: writtenByThisAttempt ? modelIdentifier : null,
          repository: repositoryPath,
          text: observationLine.text,
        };
      }),
    );
  } catch (harvestError) {
    // Harvest is never a gate: an unreadable file or a git failure warns and the run goes on.
    const failureMessage = harvestError instanceof Error ? harvestError.message : String(harvestError);
    console.log(`observations: harvest of ${workingFolder} failed — ${failureMessage}`);
  }
}

export class ObserveError extends Error {}

export type ObserveSpecTarget = { kind: "live"; specName: string; specDirectory: string } | { kind: "log-only"; specName: string | null };

function isPlainRunName(specName: string): boolean {
  return specName !== "" && !specName.startsWith(".") && !/[/\\]/.test(specName);
}

// Live means a working spec folder that is still its own repository: the run worktree's, or a
// --no-worktree run's in the checkout. An archived run is only named in the log, never written
// (archives are never rewritten); a name matching nothing is refused before anything is written.
export function resolveObserveSpecTarget(repositoryPath: string, specName: string | undefined): ObserveSpecTarget {
  if (specName === undefined) return { kind: "log-only", specName: null };
  // The name is joined under specs/, the worktrees root and the archive root, so a separator or
  // a dot name would escape them: `..` resolves to the checkout itself, which has a .git, and
  // observe would commit into the user's branch. A run name is one plain path segment.
  if (!isPlainRunName(specName)) throw new ObserveError(`${specName} is not a run name (NNNN-slug); nothing written`);
  const liveSpecDirectory = [
    join(worktreesRootForRepository(repositoryPath), specName, specsDirectoryName, specName),
    join(repositoryPath, specsDirectoryName, specName),
  ].find((candidateDirectory) => existsSync(join(candidateDirectory, ".git")));
  if (liveSpecDirectory) return { kind: "live", specName, specDirectory: liveSpecDirectory };
  if (existsSync(join(archiveRootForRepository(repositoryPath), specName))) return { kind: "log-only", specName };
  throw new ObserveError(`no live run or archived run named ${specName} for this repository; nothing written`);
}

// `devpipe observe "<text>"`: a human entry. In a live spec folder the line is appended and
// committed under a devpipe subject, so the next stage entry never announces it as a human edit
// and harvest — computing the same content id — never logs it twice. Elsewhere the entry goes
// to the log alone, its ordinal counted over the log so a repeated text gets a new id.
export function recordHumanObservation(
  observationText: string,
  repositoryPath: string,
  specTarget: ObserveSpecTarget,
): ObservationLogEntry {
  if (/[\r\n]/.test(observationText)) throw new ObserveError("an observation is one line; the text contains a line break");
  let observationLogEntryId: string;
  if (specTarget.kind === "live") {
    const observationsFilePath = join(specTarget.specDirectory, observationsFileName);
    const existingText = existsSync(observationsFilePath) ? readFileSync(observationsFilePath, "utf8") : "";
    const separator = existingText === "" || existingText.endsWith("\n") ? "" : "\n";
    appendFileSync(observationsFilePath, `${separator}${observationText}\n`);
    commitSpecFile(specTarget.specDirectory, observationsFilePath, "devpipe: observe");
    const ordinal = observationLinesOf(readFileSync(observationsFilePath, "utf8")).filter(
      (observationLine) => observationLine.text === observationText,
    ).length;
    observationLogEntryId = observationId(repositoryPath, specTarget.specName, observationText, ordinal);
  } else {
    const loggedIds = new Set(readObservations().map((observation) => observation.id));
    let ordinal = 1;
    while (loggedIds.has(observationId(repositoryPath, specTarget.specName, observationText, ordinal))) ordinal += 1;
    observationLogEntryId = observationId(repositoryPath, specTarget.specName, observationText, ordinal);
  }
  const observationLogEntry: ObservationLogEntry = {
    kind: "observation",
    id: observationLogEntryId,
    date: new Date().toISOString(),
    spec: specTarget.specName,
    stage: humanWriterName,
    model: null,
    repository: repositoryPath,
    text: observationText,
  };
  if (!appendObservationsLogLines([observationLogEntry])) {
    throw new ObserveError(
      `the observation was not logged${specTarget.kind === "live" ? `; it stays in ${specTarget.specName}/${observationsFileName} for the next harvest` : ""}`,
    );
  }
  return observationLogEntry;
}

export function unfiledObservationsNewestFirst(): Observation[] {
  return readObservations()
    .filter((observation) => observation.filedIssueRef === null)
    .reverse();
}

export function formatObservationListLine(observation: Observation): string {
  return `${observation.id}  ${observation.date.slice(0, 10)}  ${observation.spec ?? "-"}  ${observation.stage}  ${observation.text}`;
}

// Returns the issue-ref the new mark replaces, or null when the entry was unfiled.
export function markObservationFiled(observationId: string, issueRef: string): string | null {
  const observation = readObservations().find((candidate) => candidate.id === observationId);
  if (!observation) throw new ObserveError(`no observation with id ${observationId}`);
  const filedMark: ObservationFiledMark = { kind: "filed", id: observationId, issueRef, date: new Date().toISOString() };
  if (!appendObservationsLogLines([filedMark])) throw new ObserveError(`${observationId} was not marked filed`);
  return observation.filedIssueRef;
}
