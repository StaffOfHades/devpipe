import { join } from "node:path";
import { isOneOf } from "../platform/narrowing.js";
import { edgesFileName } from "../specification/specFileNames.js";
import { commitHumanEditOf, readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";
import { type LoopBackEdgeName, loopBackEdgeNamed, loopBackEdgeOf } from "./nodes.js";

// edges.md (specs/0046): one line per loop-back event, appended by code and committed on write.
// Counts are line counts, never the numbers a line stores — those are for the human — so a
// hand edit binds: deleting a traverse line lowers a count, deleting the file resets them all.
export const edgeRecordHeading = "# Loop-back record (code-written; a hand edit binds)";

const capTrippedKinds = ["edge", "run", "edge+run"] as const;

type CapTripped = (typeof capTrippedKinds)[number];

type EdgeEvent =
  | { eventKind: "traverse"; edgeName: LoopBackEdgeName }
  | { eventKind: "halt"; edgeName: LoopBackEdgeName; capTripped: CapTripped }
  | { eventKind: "grant"; edgeName: LoopBackEdgeName; edgeGrant: number; runGrant: number };

type EdgeRecordReading = { events: EdgeEvent[] } | { malformedLineNumber: number; malformedLine: string };

const timestampPattern = String.raw`(\S+)`;
const traverseLinePattern = new RegExp(String.raw`^- ${timestampPattern} traverse (\S+) · edge \d+ · run \d+ · model \S+ · trigger \S.*$`);
const haltLinePattern = new RegExp(
  String.raw`^- ${timestampPattern} halt (\S+) · tripped (edge\+run|edge|run) · edge \d+/\d+ · run \d+/\d+$`,
);
const grantLinePattern = new RegExp(String.raw`^- ${timestampPattern} grant (\S+) · edge \+(\d+) · run \+(\d+)$`);

// Strict on purpose: a line it cannot read fails closed (a halt naming it), never counts as zero.
export function parseEdgeRecord(recordText: string): EdgeRecordReading {
  const events: EdgeEvent[] = [];
  const recordLines = recordText.split("\n");
  for (const [lineIndex, rawLine] of recordLines.entries()) {
    const recordLine = rawLine.trimEnd();
    if (recordLine === "" || recordLine === edgeRecordHeading) continue;
    const parsedEvent = parseEdgeEventLine(recordLine);
    if (parsedEvent === undefined) return { malformedLineNumber: lineIndex + 1, malformedLine: recordLine };
    events.push(parsedEvent);
  }
  return { events };
}

function parseEdgeEventLine(recordLine: string): EdgeEvent | undefined {
  const traverseMatch = traverseLinePattern.exec(recordLine);
  const haltMatch = haltLinePattern.exec(recordLine);
  const grantMatch = grantLinePattern.exec(recordLine);
  const lineMatch = traverseMatch ?? haltMatch ?? grantMatch;
  if (lineMatch === null || Number.isNaN(Date.parse(lineMatch[1]))) return undefined;
  const edgeName = loopBackEdgeNamed(lineMatch[2])?.edgeName;
  if (edgeName === undefined) return undefined;
  if (traverseMatch) return { eventKind: "traverse", edgeName };
  if (haltMatch) {
    const capTripped = haltMatch[3];
    return isOneOf(capTrippedKinds, capTripped) ? { eventKind: "halt", edgeName, capTripped } : undefined;
  }
  return grantMatch ? { eventKind: "grant", edgeName, edgeGrant: Number(grantMatch[3]), runGrant: Number(grantMatch[4]) } : undefined;
}

interface LoopBackTally {
  edgeCount: number;
  edgeAllowance: number;
  runCount: number;
  runAllowance: number;
}

function tallyOf(events: EdgeEvent[], edgeName: LoopBackEdgeName, maximumLoopBacksPerRun: number): LoopBackTally {
  const traverseEvents = events.filter((edgeEvent) => edgeEvent.eventKind === "traverse");
  const grantEvents = events.flatMap((edgeEvent) => (edgeEvent.eventKind === "grant" ? [edgeEvent] : []));
  return {
    edgeCount: traverseEvents.filter((edgeEvent) => edgeEvent.edgeName === edgeName).length,
    edgeAllowance:
      loopBackEdgeOf(edgeName).softCap +
      grantEvents.filter((grantEvent) => grantEvent.edgeName === edgeName).reduce((total, grantEvent) => total + grantEvent.edgeGrant, 0),
    runCount: traverseEvents.length,
    runAllowance: maximumLoopBacksPerRun + grantEvents.reduce((total, grantEvent) => total + grantEvent.runGrant, 0),
  };
}

// The AC7 banner form, also used in halt reasons so the two read alike.
function tallyText(edgeName: LoopBackEdgeName, tally: LoopBackTally): string {
  return `${edgeName} ${tally.edgeCount}/${tally.edgeAllowance} · run ${tally.runCount}/${tally.runAllowance}`;
}

// A human edit to the record is committed as theirs before code appends to it, so the audit
// trail never files it under a code write (principle 6).
function appendEdgeLine(specDirectory: string, eventText: string): void {
  commitHumanEditOf(specDirectory, edgesFileName);
  const recordText = readSpecArtifact(specDirectory, edgesFileName);
  const recordPrefix = recordText === "" ? `${edgeRecordHeading}\n\n` : recordText.endsWith("\n") ? recordText : `${recordText}\n`;
  writeSpecFile(specDirectory, edgesFileName, `${recordPrefix}- ${new Date().toISOString()} ${eventText}\n`);
}

export interface LoopBackHalt {
  haltReason: string;
  detailLines: string[];
}

function readEdgeEvents(specDirectory: string): { events: EdgeEvent[] } | { unreadableRecord: LoopBackHalt } {
  const recordReading = parseEdgeRecord(readSpecArtifact(specDirectory, edgesFileName));
  if ("events" in recordReading) return recordReading;
  return {
    unreadableRecord: {
      haltReason: `${edgesFileName} is malformed at line ${recordReading.malformedLineNumber}: ${recordReading.malformedLine}`,
      detailLines: [
        `${join(specDirectory, edgesFileName)} holds a line devpipe cannot read, so no loop-back count is trusted.`,
        "Fix or delete that line (deleting the file resets every count), then resume.",
      ],
    },
  };
}

export type LoopBackDecision =
  | { taken: true; edgeCount: number; bannerNote: string }
  | { taken: false; halt: "cap" | "unreadable-record"; haltReason: string; detailLines: string[] };

export interface LoopBackRequest {
  triggerText: string;
  implementModelIdentifier: string;
}

// The one decision every loop-back site asks (specs/0046): read edges.md fresh, check the
// edge's allowance, then the run's. Taken → a traverse line; at an allowance → a halt line,
// which the next resume answers with a grant. The line is written before the caller escalates,
// so an escalation-approval halt that follows never loses it and its resume never repeats it.
export function loopBackDecision(
  specDirectory: string,
  maximumLoopBacksPerRun: number,
  edgeName: LoopBackEdgeName,
  loopBackRequest: LoopBackRequest,
): LoopBackDecision {
  const allowance = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, edgeName);
  if (!allowance.taken) return allowance;
  return recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, edgeName, loopBackRequest);
}

// The decision without its traverse line, for an edge whose round is several sessions long
// (NEEDS-WEB: web-research, then the emitter folding the answers in). Its caller records the
// traversal once the round finished, so a round a usage limit, an interrupt or a missing
// output cut short is never counted and the resume gets the round it never had. A taken
// answer carries the counts the traversal will have, for the target's banner.
export function loopBackAllowance(specDirectory: string, maximumLoopBacksPerRun: number, edgeName: LoopBackEdgeName): LoopBackDecision {
  const recordReading = readEdgeEvents(specDirectory);
  if ("unreadableRecord" in recordReading) return { taken: false, halt: "unreadable-record", ...recordReading.unreadableRecord };
  const tally = tallyOf(recordReading.events, edgeName, maximumLoopBacksPerRun);
  const edgeCapReached = tally.edgeCount >= tally.edgeAllowance;
  const runCapReached = tally.runCount >= tally.runAllowance;
  if (edgeCapReached || runCapReached) {
    const capTripped: CapTripped = edgeCapReached && runCapReached ? "edge+run" : edgeCapReached ? "edge" : "run";
    appendEdgeLine(
      specDirectory,
      `halt ${edgeName} · tripped ${capTripped} · edge ${tally.edgeCount}/${tally.edgeAllowance} · run ${tally.runCount}/${tally.runAllowance}`,
    );
    const capDescription =
      capTripped === "edge"
        ? `${edgeName} reached its soft cap`
        : capTripped === "run"
          ? "the run reached its loop-back soft cap"
          : `${edgeName} and the run reached their soft caps`;
    const { edgeGrant, runGrant } = grantFor(edgeName, capTripped, maximumLoopBacksPerRun);
    return {
      taken: false,
      halt: "cap",
      haltReason: `${capDescription}: ${tallyText(edgeName, tally)}`,
      detailLines: [`The next resume grants one more batch (${edgeName} +${edgeGrant}, run +${runGrant}), recorded in ${edgesFileName}.`],
    };
  }
  const tallyAfter = { ...tally, edgeCount: tally.edgeCount + 1, runCount: tally.runCount + 1 };
  return { taken: true, edgeCount: tallyAfter.edgeCount, bannerNote: tallyText(edgeName, tallyAfter) };
}

// Re-reads the record: a hand edit made while a NEEDS-WEB round ran binds here too, and one
// that left the record unreadable halts instead of being appended to.
export function recordLoopBackTraversal(
  specDirectory: string,
  maximumLoopBacksPerRun: number,
  edgeName: LoopBackEdgeName,
  { triggerText, implementModelIdentifier }: LoopBackRequest,
): LoopBackDecision {
  const recordReading = readEdgeEvents(specDirectory);
  if ("unreadableRecord" in recordReading) return { taken: false, halt: "unreadable-record", ...recordReading.unreadableRecord };
  const tally = tallyOf(recordReading.events, edgeName, maximumLoopBacksPerRun);
  const tallyAfter = { ...tally, edgeCount: tally.edgeCount + 1, runCount: tally.runCount + 1 };
  appendEdgeLine(
    specDirectory,
    `traverse ${edgeName} · edge ${tallyAfter.edgeCount} · run ${tallyAfter.runCount} · model ${implementModelIdentifier} · ` +
      `trigger ${triggerText.replace(/\s+/g, " ").trim() || "(none)"}`,
  );
  return { taken: true, edgeCount: tallyAfter.edgeCount, bannerNote: tallyText(edgeName, tallyAfter) };
}

// AC6: an edge trip grows the edge and the run by the edge's cap; a run trip grows the run by
// the run cap, and the edge by its own cap only when it was at its allowance too. Either way
// the traversal that tripped is possible right after, and a runaway halts after each batch.
function grantFor(
  edgeName: LoopBackEdgeName,
  capTripped: CapTripped,
  maximumLoopBacksPerRun: number,
): { edgeGrant: number; runGrant: number } {
  const edgeSoftCap = loopBackEdgeOf(edgeName).softCap;
  if (capTripped === "edge") return { edgeGrant: edgeSoftCap, runGrant: edgeSoftCap };
  return { edgeGrant: capTripped === "edge+run" ? edgeSoftCap : 0, runGrant: maximumLoopBacksPerRun };
}

// Run once per invocation before any traversal, whatever --from or --stages it names: the halt
// is what the human approved by resuming. Only a halt line as the record's last event earns a
// grant, so a resume after any other halt — or a second resume — grants nothing.
export function grantAfterCapHalt(specDirectory: string, maximumLoopBacksPerRun: number): LoopBackHalt | undefined {
  const recordReading = readEdgeEvents(specDirectory);
  if ("unreadableRecord" in recordReading) return recordReading.unreadableRecord;
  const lastEvent = recordReading.events.at(-1);
  if (lastEvent?.eventKind !== "halt") return undefined;
  const { edgeGrant, runGrant } = grantFor(lastEvent.edgeName, lastEvent.capTripped, maximumLoopBacksPerRun);
  appendEdgeLine(specDirectory, `grant ${lastEvent.edgeName} · edge +${edgeGrant} · run +${runGrant}`);
  console.log(`loop-back: resuming after a cap halt grants ${lastEvent.edgeName} +${edgeGrant}, run +${runGrant}`);
  return undefined;
}
