import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isOneOf, parseJsonRecord } from "../platform/narrowing.js";
import { devpipeConfigFileName } from "../platform/worktree.js";
import { BitbucketForge } from "./bitbucket.js";
import { originRemoteUrl, runForgeCommand } from "./forgeCommand.js";
import { GithubForge } from "./github.js";
import { GitlabForge } from "./gitlab.js";

export const forgeNames = ["github", "gitlab", "bitbucket"] as const;

export type ForgeName = (typeof forgeNames)[number];

export interface ForgeIssue {
  forgeName: ForgeName;
  issueReference: string;
  url: string;
  title: string;
  body: string;
}

export interface ForgeMergeRequest {
  forgeName: ForgeName;
  mergeRequestNumber: string;
  url: string;
  title: string;
  body: string;
  authorLogin: string;
  baseRefName: string;
  headRefName: string;
  headSha: string;
}

export interface MergeRequestDocument {
  title: string;
  body: string;
}

export type ForgeMergeRequestState = "merged" | "open" | "closed";

export interface ForgeMergeRequestStatus {
  state: ForgeMergeRequestState;
  mergedAt?: string;
}

export type FormalReviewAction = "approve" | "request-changes";

// The one contract devpipe speaks to a code host through. Callers know inputs and outputs only;
// which CLI or REST route answers is each implementation's business (src/forges/). A method
// throws when the forge refuses; a fallback on failure is the caller's decision, except where a
// method's own comment says otherwise.
export interface Forge {
  readonly forgeName: ForgeName;

  fetchIssue(issueReference: string): ForgeIssue;
  createIssue(title: string, body: string): ForgeIssue;
  commentOnIssue(issueReference: string, commentBody: string): void;

  fetchMergeRequest(mergeRequestNumber: string): ForgeMergeRequest;
  fetchMergeRequestStatus(mergeRequestNumber: string): ForgeMergeRequestStatus;
  // Undefined when the branch has no merge request or the lookup fails: every caller falls back
  // (create one, name the branch instead). An interrupt still throws.
  findMergeRequestUrl(branchName: string): string | undefined;
  // Returns the merge request's URL.
  openOrUpdateMergeRequest(branchName: string, document: MergeRequestDocument): string;
  // What `git fetch origin <ref>` needs to bring the merge request's head commit in.
  mergeRequestHeadFetchRef(mergeRequest: ForgeMergeRequest): string;
  // Posts the body, and the formal action when one is asked for. False when the forge has no
  // such action: the body is posted all the same.
  postMergeRequestReview(mergeRequestNumber: string, reviewBody: string, formalReviewAction?: FormalReviewAction): boolean;
}

const undetectableForgeMessage = 'cannot detect forge: origin remote host matches no known forge and .devpipe.json has no "forge" key';

function configuredForgeName(repositoryDirectory: string): ForgeName | undefined {
  const configPath = join(repositoryDirectory, devpipeConfigFileName);
  if (!existsSync(configPath)) return undefined;
  try {
    const configuredForge = parseJsonRecord(readFileSync(configPath, "utf8")).forge;
    return isOneOf(forgeNames, configuredForge) ? configuredForge : undefined;
  } catch {
    return undefined;
  }
}

function remoteForgeName(repositoryDirectory: string): ForgeName | undefined {
  const remoteUrl = originRemoteUrl(repositoryDirectory);
  if (!remoteUrl) return undefined;
  // Extract the bare host from any remote URL shape — https://host/…,
  // ssh://git@host/…, or scp-style git@host:… — by stripping the scheme,
  // then the user@ prefix, then cutting at the first / or : separator.
  const remoteHost = remoteUrl
    .replace(/^[a-z+]+:\/\//, "")
    .replace(/^[^@]+@/, "")
    .split(/[/:]/)[0];
  return forgeNames.find((forgeName) => remoteHost.includes(forgeName));
}

// Detection from scratch: the `.devpipe.json` "forge" key, then the origin remote's host.
export function detectForge(repositoryDirectory: string): ForgeName | undefined {
  return configuredForgeName(repositoryDirectory) ?? remoteForgeName(repositoryDirectory);
}

// The project's forge is recorded in the repository's own git config: every worktree of the
// repository reads the same value, no stage can write it (`.git` is unwritable to all of them),
// and `git config devpipe.forge` shows or corrects it by hand.
const forgeRecordConfigKey = "devpipe.forge";
const forgeNameByRepositoryDirectory = new Map<string, ForgeName>();

export function recordedForgeName(repositoryDirectory: string): ForgeName | undefined {
  try {
    const recordedValue = runForgeCommand("git", ["config", "--get", forgeRecordConfigKey], { workingDirectory: repositoryDirectory });
    return forgeNames.find((forgeName) => forgeName === recordedValue);
  } catch {
    return undefined;
  }
}

function writeForgeRecord(repositoryDirectory: string, forgeName: ForgeName): void {
  try {
    runForgeCommand("git", ["config", "--local", forgeRecordConfigKey, forgeName], { workingDirectory: repositoryDirectory });
  } catch {
    // Not a git repository, or a read-only one: the forge is detected again next time.
  }
}

export interface ForgeRecordOutcome {
  forgeName: ForgeName | undefined;
  previousForgeName: ForgeName | undefined;
  // The origin remote exists but its host names no known forge, so the record answered alone:
  // it may be the owner's hand-set word for a self-hosted host, or left over from the host
  // the repository moved away from. Code cannot tell which; the caller says so.
  recordKeptForUnrecognizedOrigin: boolean;
}

// Command initialization: the one place the forge is detected again, so a repository that moved
// hosts is noticed at the start of a command and nowhere in the middle of one. A repository whose
// forge can no longer be detected keeps its record.
export function recordProjectForge(repositoryDirectory: string): ForgeRecordOutcome {
  const previousForgeName = recordedForgeName(repositoryDirectory);
  const detectedForgeName = detectForge(repositoryDirectory);
  const forgeName = detectedForgeName ?? previousForgeName;
  if (detectedForgeName !== undefined && detectedForgeName !== previousForgeName) writeForgeRecord(repositoryDirectory, detectedForgeName);
  if (forgeName !== undefined) forgeNameByRepositoryDirectory.set(repositoryDirectory, forgeName);
  const recordKeptForUnrecognizedOrigin =
    detectedForgeName === undefined && previousForgeName !== undefined && originRemoteUrl(repositoryDirectory) !== undefined;
  return { forgeName, previousForgeName, recordKeptForUnrecognizedOrigin };
}

// Every read after initialization: this process's answer, then the config key (a file read, and
// the owner's explicit word), then the record. Only a repository with neither is detected, and
// recorded, here — a caller that skipped initialization.
export function projectForgeName(repositoryDirectory: string): ForgeName | undefined {
  const knownForgeName = forgeNameByRepositoryDirectory.get(repositoryDirectory);
  if (knownForgeName !== undefined) return knownForgeName;
  const forgeName =
    configuredForgeName(repositoryDirectory) ?? recordedForgeName(repositoryDirectory) ?? recordProjectForge(repositoryDirectory).forgeName;
  if (forgeName !== undefined) forgeNameByRepositoryDirectory.set(repositoryDirectory, forgeName);
  return forgeName;
}

export function forgeNamed(forgeName: ForgeName, repositoryDirectory: string): Forge {
  if (forgeName === "github") return new GithubForge(repositoryDirectory);
  if (forgeName === "gitlab") return new GitlabForge(repositoryDirectory);
  return new BitbucketForge(repositoryDirectory);
}

export function findProjectForge(repositoryDirectory: string): Forge | undefined {
  const forgeName = projectForgeName(repositoryDirectory);
  return forgeName === undefined ? undefined : forgeNamed(forgeName, repositoryDirectory);
}

export function requireProjectForge(repositoryDirectory: string): Forge {
  const forge = findProjectForge(repositoryDirectory);
  if (!forge) throw new Error(undetectableForgeMessage);
  return forge;
}

export function forgeIssueMarkdown(forgeIssue: ForgeIssue): string {
  return (
    `# Issue ${forgeIssue.issueReference} — ${forgeIssue.title}\n\n` +
    `Forge: ${forgeIssue.forgeName}\nURL: ${forgeIssue.url}\n\n${forgeIssue.body}\n`
  );
}

export function parseMergeRequestNumber(mergeRequestReference: string): string {
  const urlMatch = /(?:pull|merge_requests|pull-requests)\/(\d+)/.exec(mergeRequestReference);
  if (urlMatch) return urlMatch[1];
  const bareNumber = /^#?(\d+)$/.exec(mergeRequestReference.trim());
  if (bareNumber) return bareNumber[1];
  throw new Error(`cannot parse a merge request number from: ${mergeRequestReference}`);
}
