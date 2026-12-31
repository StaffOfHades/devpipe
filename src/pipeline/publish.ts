import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { childFailureOutput } from "../platform/narrowing.js";
import { requireProjectForge, type Forge, type MergeRequestDocument } from "../forge/forge.js";
import { plainOutputEnvironment } from "../forge/forgeCommand.js";
import { rethrowRunInterruption } from "../platform/runInterruption.js";

export type PublishOutcome =
  | { published: true; branchName: string; mergeRequestUrl?: string; mergeRequestSkipReason?: string }
  | { published: false; skipReason: string };

export type { MergeRequestDocument };

function run(command: string, commandArguments: string[], workingDirectory: string, standardInput?: string): string {
  return execFileSync(command, commandArguments, {
    cwd: workingDirectory,
    stdio: "pipe",
    input: standardInput,
    env: plainOutputEnvironment(),
  })
    .toString()
    .trim();
}

function failureText(commandError: unknown): string {
  const standardError = childFailureOutput(commandError).standardError.trim();
  const message = standardError || (commandError instanceof Error ? commandError.message : String(commandError));
  return message.split("\n").slice(0, 3).join(" ");
}

export function parseMergeRequestDocument(mergeRequestMarkdown: string): MergeRequestDocument {
  const lines = mergeRequestMarkdown.trim().split("\n");
  const titleLineIndex = lines.findIndex((line) => line.startsWith("# "));
  if (titleLineIndex === -1) {
    return { title: (lines.find((line) => line.trim() !== "") ?? "").trim(), body: mergeRequestMarkdown.trim() };
  }
  return {
    title: lines[titleLineIndex].slice(2).trim(),
    body: [...lines.slice(0, titleLineIndex), ...lines.slice(titleLineIndex + 1)].join("\n").trim(),
  };
}

// Never forced: a rejection means the remote has commits the local branch lacks (a
// reviewer's fix pushed to the MR), and overwriting them would lose that work.
export function pushRunBranch(
  repositoryDirectory: string,
  branchName: string,
): { pushed: true } | { pushed: false; skipReason: string } {
  try {
    run("git", ["remote", "get-url", "origin"], repositoryDirectory);
  } catch (remoteError) {
    rethrowRunInterruption(remoteError, "push");
    return { pushed: false, skipReason: "no origin remote" };
  }
  try {
    run("git", ["push", "origin", `HEAD:refs/heads/${branchName}`], repositoryDirectory);
    return { pushed: true };
  } catch (pushError) {
    rethrowRunInterruption(pushError, "push");
    const pushFailure = failureText(pushError);
    const remoteIsAhead = /non-fast-forward|fetch first|rejected/.test(pushFailure);
    return {
      pushed: false,
      skipReason: remoteIsAhead
        ? `origin/${branchName} has commits the local branch lacks — pull them into ${repositoryDirectory} ` +
          `and resume --from merge-request`
        : pushFailure,
    };
  }
}

export function publishMergeRequest(
  repositoryDirectory: string,
  branchName: string,
  mergeRequestFilePath: string,
  forge?: Forge,
): PublishOutcome {
  const pushOutcome = pushRunBranch(repositoryDirectory, branchName);
  if (!pushOutcome.pushed) return { published: false, skipReason: pushOutcome.skipReason };
  let mergeRequestDocument: MergeRequestDocument;
  try {
    mergeRequestDocument = parseMergeRequestDocument(readFileSync(mergeRequestFilePath, "utf8"));
  } catch {
    return { published: true, branchName, mergeRequestSkipReason: "merge-request.md missing" };
  }
  try {
    const mergeRequestUrl = (forge ?? requireProjectForge(repositoryDirectory)).openOrUpdateMergeRequest(branchName, mergeRequestDocument);
    return { published: true, branchName, mergeRequestUrl };
  } catch (mergeRequestError) {
    rethrowRunInterruption(mergeRequestError, "merge request");
    return { published: true, branchName, mergeRequestSkipReason: failureText(mergeRequestError) };
  }
}

export function publishOutcomeMarkdown(publishOutcome: PublishOutcome): string {
  if (!publishOutcome.published) return `# Publish\n\nPUSH-SKIPPED: ${publishOutcome.skipReason}\n`;
  const mergeRequestLine = publishOutcome.mergeRequestUrl
    ? `MR: ${publishOutcome.mergeRequestUrl}`
    : `MR-SKIPPED: ${publishOutcome.mergeRequestSkipReason}`;
  return `# Publish\n\nPUSHED: ${publishOutcome.branchName} to origin\n${mergeRequestLine}\n`;
}
