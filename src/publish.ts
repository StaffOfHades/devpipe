import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { bitbucketAuthenticationArguments, bitbucketRepositoryPath, detectForge } from "./forge.js";
import { rethrowRunInterruption } from "./runInterruption.js";

export type PublishOutcome =
  | { published: true; branchName: string; mergeRequestUrl?: string; mergeRequestSkipReason?: string }
  | { published: false; skipReason: string };

export interface MergeRequestDocument {
  title: string;
  body: string;
}

function run(command: string, commandArguments: string[], workingDirectory: string, standardInput?: string): string {
  return execFileSync(command, commandArguments, {
    cwd: workingDirectory,
    stdio: "pipe",
    input: standardInput,
  })
    .toString()
    .trim();
}

function failureText(commandError: unknown): string {
  const standardError = (commandError as { stderr?: Buffer }).stderr?.toString().trim();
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

function openGithubMergeRequest(repositoryDirectory: string, branchName: string, document: MergeRequestDocument): string {
  let existingUrl: string | undefined;
  try {
    existingUrl = JSON.parse(run("gh", ["pr", "view", branchName, "--json", "url"], repositoryDirectory)).url;
  } catch (lookupError) {
    rethrowRunInterruption(lookupError, "merge request lookup");
  }
  if (existingUrl) {
    run("gh", ["pr", "edit", branchName, "--title", document.title, "--body-file", "-"], repositoryDirectory, document.body);
    return existingUrl;
  }
  return run(
    "gh",
    ["pr", "create", "--head", branchName, "--title", document.title, "--body-file", "-"],
    repositoryDirectory,
    document.body,
  );
}

function openGitlabMergeRequest(repositoryDirectory: string, branchName: string, document: MergeRequestDocument): string {
  let existingUrl: string | undefined;
  try {
    existingUrl = JSON.parse(run("glab", ["mr", "view", branchName, "--output", "json"], repositoryDirectory)).web_url;
  } catch (lookupError) {
    rethrowRunInterruption(lookupError, "merge request lookup");
  }
  if (existingUrl) {
    run("glab", ["mr", "update", branchName, "--title", document.title, "--description", document.body], repositoryDirectory);
    return existingUrl;
  }
  const createOutput = run(
    "glab",
    ["mr", "create", "--source-branch", branchName, "--title", document.title, "--description", document.body, "--yes"],
    repositoryDirectory,
  );
  return createOutput.split("\n").find((line) => line.startsWith("http")) ?? createOutput;
}

function openBitbucketMergeRequest(repositoryDirectory: string, branchName: string, document: MergeRequestDocument): string {
  const pullRequestJson = JSON.parse(
    run(
      "curl",
      [
        "-sf",
        ...bitbucketAuthenticationArguments(),
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@-",
        `https://api.bitbucket.org/2.0/repositories/${bitbucketRepositoryPath(repositoryDirectory)}/pullrequests`,
      ],
      repositoryDirectory,
      JSON.stringify({ title: document.title, description: document.body, source: { branch: { name: branchName } } }),
    ),
  );
  return pullRequestJson.links?.html?.href ?? "";
}

export function openOrUpdateMergeRequest(
  repositoryDirectory: string,
  branchName: string,
  document: MergeRequestDocument,
): string {
  const forgeName = detectForge(repositoryDirectory);
  if (forgeName === "github") return openGithubMergeRequest(repositoryDirectory, branchName, document);
  if (forgeName === "gitlab") return openGitlabMergeRequest(repositoryDirectory, branchName, document);
  if (forgeName === "bitbucket") return openBitbucketMergeRequest(repositoryDirectory, branchName, document);
  throw new Error('cannot detect forge: origin remote host matches no known forge and .devpipe.json has no "forge" key');
}

export function publishMergeRequest(
  repositoryDirectory: string,
  branchName: string,
  mergeRequestFilePath: string,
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
    const mergeRequestUrl = openOrUpdateMergeRequest(repositoryDirectory, branchName, mergeRequestDocument);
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
