import { basename } from "node:path";
import { paint } from "../platform/terminal.js";
import type { PipelineNodeName } from "./nodes.js";

export function issueResumeFlagsOf(issueReference: string | undefined): string {
  return issueReference ? ` --issue ${issueReference}` : "";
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
