import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bitbucketAuthenticationArguments, bitbucketRepositoryPath, detectForge } from "./forge.js";
import { parseMergeRequestNumber } from "./review.js";
import {
  devpipeCommit,
  formatSpecFormatFinding,
  lintSpecFolder,
  parseSpecFormatVersion,
  type SpecFormatFinding,
} from "./specFormat.js";
import { archiveSpecFolder, canonicalPath, specDirectoryPath, writeSpecFile } from "./specRepository.js";
import { archiveRootForRepository, specDirectoryNameFromRunBranch, worktreesRootForRepository } from "./worktree.js";

export type MergeRequestState = "merged" | "open" | "closed" | "unknown";

export interface MergeRequestStatus {
  url: string;
  state: MergeRequestState;
  mergedAt?: string;
}

export interface RunWorkspace {
  specDirectoryName: string;
  worktreePath: string;
  branchName: string;
}

export type CleanupDecision =
  | {
      specDirectoryName: string;
      action: "removed" | "would-remove";
      reason: string;
      archivePath: string;
      formatFindings: SpecFormatFinding[];
    }
  | { specDirectoryName: string; action: "kept"; reason: string };

export interface CleanupOptions {
  runNames?: string[];
  dryRun?: boolean;
  force?: boolean;
  mergeRequestStatusLookup?: (repositoryDirectory: string, mergeRequestUrl: string) => MergeRequestStatus;
  now?: () => Date;
}

function git(directory: string, gitArguments: string[]): string {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

export function listRunWorkspaces(repositoryDirectory: string): RunWorkspace[] {
  git(repositoryDirectory, ["worktree", "prune"]);
  const worktreesRoot = canonicalPath(worktreesRootForRepository(repositoryDirectory));
  const workspaces: RunWorkspace[] = [];
  let currentPath: string | undefined;
  for (const line of git(repositoryDirectory, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) currentPath = line.slice("worktree ".length);
    if (!line.startsWith("branch refs/heads/") || currentPath === undefined) continue;
    const branchName = line.slice("branch refs/heads/".length);
    const specDirectoryName = specDirectoryNameFromRunBranch(branchName);
    if (specDirectoryName !== undefined && canonicalPath(dirname(currentPath)) === worktreesRoot) {
      workspaces.push({ specDirectoryName, worktreePath: currentPath, branchName });
    }
  }
  return workspaces;
}

export function mergeRequestUrlFromPublish(publishMarkdown: string): string | undefined {
  return publishMarkdown
    .split("\n")
    .map((line) => /^MR:\s*(\S+)/.exec(line.trim())?.[1])
    .find((url): url is string => url !== undefined);
}

export function fetchMergeRequestStatus(repositoryDirectory: string, mergeRequestUrl: string): MergeRequestStatus {
  const forgeName = detectForge(repositoryDirectory);
  const mergeRequestNumber = parseMergeRequestNumber(mergeRequestUrl);
  if (forgeName === "github") {
    const pullRequest = JSON.parse(
      execFileSync("gh", ["pr", "view", mergeRequestNumber, "--json", "state,mergedAt"], {
        cwd: repositoryDirectory,
        stdio: "pipe",
      }).toString(),
    );
    const state: MergeRequestState =
      pullRequest.state === "MERGED" ? "merged" : pullRequest.state === "OPEN" ? "open" : "closed";
    return { url: mergeRequestUrl, state, mergedAt: pullRequest.mergedAt ?? undefined };
  }
  if (forgeName === "gitlab") {
    const mergeRequest = JSON.parse(
      execFileSync("glab", ["mr", "view", mergeRequestNumber, "--output", "json"], {
        cwd: repositoryDirectory,
        stdio: "pipe",
      }).toString(),
    );
    const state: MergeRequestState =
      mergeRequest.state === "merged" ? "merged" : mergeRequest.state === "opened" ? "open" : "closed";
    return { url: mergeRequestUrl, state, mergedAt: mergeRequest.merged_at ?? undefined };
  }
  if (forgeName === "bitbucket") {
    const pullRequest = JSON.parse(
      execFileSync(
        "curl",
        [
          "-sf",
          ...bitbucketAuthenticationArguments(),
          `https://api.bitbucket.org/2.0/repositories/${bitbucketRepositoryPath(repositoryDirectory)}/pullrequests/${mergeRequestNumber}`,
        ],
        { stdio: "pipe" },
      ).toString(),
    );
    const state: MergeRequestState =
      pullRequest.state === "MERGED" ? "merged" : pullRequest.state === "OPEN" ? "open" : "closed";
    return { url: mergeRequestUrl, state, mergedAt: pullRequest.updated_on ?? undefined };
  }
  return { url: mergeRequestUrl, state: "unknown" };
}

function worktreeIsDirty(worktreePath: string): boolean {
  return git(worktreePath, ["status", "--porcelain"]) !== "";
}

// Compares against the tracking ref as it stands — no fetch — so cleanup works offline;
// a branch whose remote was deleted after the merge has no tracking ref and is not ahead.
function commitsAheadOfOrigin(worktreePath: string, branchName: string): number {
  try {
    git(worktreePath, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branchName}`]);
  } catch {
    return 0;
  }
  return Number(git(worktreePath, ["rev-list", "--count", `origin/${branchName}..HEAD`]));
}

interface RunRecordPresence {
  specFolder: boolean;
  archiveFolder: boolean;
}

// No spec folder and no archive: the run failed or was interrupted before its spec folder
// existed (an interrupted cleanup also leaves no spec folder, but its archive is the record).
function keepReason(
  workspace: RunWorkspace,
  runRecordPresence: RunRecordPresence,
  publishRecordPath: string,
  mergeRequestStatus: MergeRequestStatus | undefined,
): string | undefined {
  if (!runRecordPresence.specFolder && !runRecordPresence.archiveFolder) return "no spec folder (run never started)";
  if (!existsSync(publishRecordPath)) return "never published (no publish.md)";
  if (mergeRequestStatus === undefined) return "publish.md names no MR";
  if (mergeRequestStatus.state === "open") return `MR open: ${mergeRequestStatus.url}`;
  if (mergeRequestStatus.state === "closed") return `MR closed without merge: ${mergeRequestStatus.url} (--force to discard)`;
  if (mergeRequestStatus.state === "unknown") return `MR state unknown: ${mergeRequestStatus.url}`;
  if (worktreeIsDirty(workspace.worktreePath)) return "worktree has uncommitted changes (--force to discard)";
  const aheadCount = commitsAheadOfOrigin(workspace.worktreePath, workspace.branchName);
  if (aheadCount > 0) return `branch is ${aheadCount} commit(s) ahead of origin/${workspace.branchName} (--force to discard)`;
  return undefined;
}

// Pre-0019 runs wrote no stamp; "unknown" tells the reader to fall back to inspection.
function recordedSpecFormatVersion(specDirectory: string): string {
  const baseCommitPath = join(specDirectory, "base-commit.md");
  const recordedVersion = existsSync(baseCommitPath)
    ? parseSpecFormatVersion(readFileSync(baseCommitPath, "utf8"))
    : undefined;
  return recordedVersion === undefined ? "unknown" : String(recordedVersion);
}

const forcedRemovalLine = "FORCED: removed regardless of MR state and worktree status\n";

// A forced removal of a run that never started still leaves an archive folder: with the
// branch gone it is the only record that keeps the run's number from being reused.
function speclessCleanupMarkdown(workspace: RunWorkspace, branchHead: string, archivedAt: string): string {
  return (
    `# Cleanup\n\n` +
    `ARCHIVED-AT: ${archivedAt}\n` +
    `RUN-STARTED: no\n` +
    `BRANCH: ${workspace.branchName}\n` +
    `BRANCH-HEAD: ${branchHead}\n` +
    `WORKTREE: ${workspace.worktreePath}\n` +
    forcedRemovalLine +
    `DEVPIPE-COMMIT: ${devpipeCommit()}\n`
  );
}

function cleanupMarkdown(
  workspace: RunWorkspace,
  specDirectory: string,
  mergeRequestStatus: MergeRequestStatus | undefined,
  branchHead: string,
  archivedAt: string,
  forced: boolean,
  formatFindings: SpecFormatFinding[],
): string {
  const mergeRequestLines =
    mergeRequestStatus === undefined
      ? ["MR: none"]
      : [
          `MR: ${mergeRequestStatus.url}`,
          `MR-STATE: ${mergeRequestStatus.state}`,
          ...(mergeRequestStatus.mergedAt ? [`MERGED-AT: ${mergeRequestStatus.mergedAt}`] : []),
        ];
  return (
    `# Cleanup\n\n` +
    `ARCHIVED-AT: ${archivedAt}\n` +
    `${mergeRequestLines.join("\n")}\n` +
    `BRANCH: ${workspace.branchName}\n` +
    `BRANCH-HEAD: ${branchHead}\n` +
    `WORKTREE: ${workspace.worktreePath}\n` +
    (forced ? forcedRemovalLine : "") +
    `SPEC-FORMAT: ${recordedSpecFormatVersion(specDirectory)}\n` +
    `DEVPIPE-COMMIT: ${devpipeCommit()}\n` +
    (formatFindings.length === 0
      ? "FORMAT-LINT: clean\n"
      : formatFindings.map((finding) => `FORMAT-LINT: ${formatSpecFormatFinding(finding)}\n`).join(""))
  );
}

function removeExcludeLine(repositoryDirectory: string, excludeLine: string): void {
  const commonGitDirectory = git(repositoryDirectory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const excludeFilePath = join(commonGitDirectory, "info", "exclude");
  if (!existsSync(excludeFilePath)) return;
  const remainingLines = readFileSync(excludeFilePath, "utf8")
    .split("\n")
    .filter((line) => line !== excludeLine);
  writeFileSync(excludeFilePath, remainingLines.join("\n"));
}

// Archive first, remove second. A live spec folder always refreshes the archive — the
// publish-time copy is a draft, and edits made since publishing must reach the final
// record. A spec folder already gone means an earlier cleanup was interrupted after
// archiving; that archive is the only copy left and is kept as it is. Neither folder means
// the run never started; only a forced removal reaches that case.
function archiveAndRemove(
  repositoryDirectory: string,
  workspace: RunWorkspace,
  specDirectory: string,
  mergeRequestStatus: MergeRequestStatus | undefined,
  archivePath: string,
  forced: boolean,
  archivedAt: string,
  formatFindings: SpecFormatFinding[],
): void {
  if (existsSync(specDirectory)) {
    archiveSpecFolder(specDirectory, archivePath);
    const branchHead = git(workspace.worktreePath, ["rev-parse", "HEAD"]);
    writeSpecFile(
      archivePath,
      "cleanup.md",
      cleanupMarkdown(workspace, specDirectory, mergeRequestStatus, branchHead, archivedAt, forced, formatFindings),
    );
  } else if (!existsSync(archivePath)) {
    mkdirSync(archivePath, { recursive: true });
    const branchHead = git(workspace.worktreePath, ["rev-parse", "HEAD"]);
    writeFileSync(join(archivePath, "cleanup.md"), speclessCleanupMarkdown(workspace, branchHead, archivedAt));
  }
  git(repositoryDirectory, ["worktree", "remove", "--force", workspace.worktreePath]);
  git(repositoryDirectory, ["branch", "-D", workspace.branchName]);
  removeExcludeLine(repositoryDirectory, `/specs/${workspace.specDirectoryName}/`);
}

export function cleanupRuns(repositoryDirectory: string, cleanupOptions: CleanupOptions = {}): CleanupDecision[] {
  const {
    runNames,
    dryRun = false,
    force = false,
    mergeRequestStatusLookup = fetchMergeRequestStatus,
    now = () => new Date(),
  } = cleanupOptions;
  if (force && (runNames === undefined || runNames.length === 0)) {
    throw new Error("--force applies only to named runs: devpipe cleanup <NNNN-slug> --force");
  }
  const workspaces = listRunWorkspaces(repositoryDirectory);
  const selectedWorkspaces =
    runNames === undefined || runNames.length === 0
      ? workspaces
      : runNames.map((runName) => {
          const workspace = workspaces.find((candidate) => candidate.specDirectoryName === runName);
          if (!workspace) throw new Error(`no run worktree for ${runName} under ${worktreesRootForRepository(repositoryDirectory)}`);
          return workspace;
        });

  const decisions: CleanupDecision[] = [];
  for (const workspace of selectedWorkspaces) {
    const specDirectory = specDirectoryPath(workspace.worktreePath, workspace.specDirectoryName);
    const archivePath = join(archiveRootForRepository(repositoryDirectory), workspace.specDirectoryName);
    // An interrupted cleanup leaves no spec folder; the archive's publish.md is then the
    // run's only record that it published and which MR to check.
    const publishRecordPath = join(existsSync(specDirectory) ? specDirectory : archivePath, "publish.md");
    const mergeRequestUrl = existsSync(publishRecordPath)
      ? mergeRequestUrlFromPublish(readFileSync(publishRecordPath, "utf8"))
      : undefined;
    const mergeRequestStatus =
      mergeRequestUrl === undefined ? undefined : mergeRequestStatusLookup(repositoryDirectory, mergeRequestUrl);
    const runRecordPresence = { specFolder: existsSync(specDirectory), archiveFolder: existsSync(archivePath) };
    const reasonToKeep = force ? undefined : keepReason(workspace, runRecordPresence, publishRecordPath, mergeRequestStatus);
    if (reasonToKeep !== undefined) {
      decisions.push({ specDirectoryName: workspace.specDirectoryName, action: "kept", reason: reasonToKeep });
      continue;
    }
    const reason = force
      ? "forced"
      : `MR merged${mergeRequestStatus?.mergedAt ? ` ${mergeRequestStatus.mergedAt.slice(0, 10)}` : ""}: ${mergeRequestStatus?.url}`;
    const formatFindings = existsSync(specDirectory) ? lintSpecFolder(specDirectory) : [];
    if (!dryRun) {
      archiveAndRemove(
        repositoryDirectory,
        workspace,
        specDirectory,
        mergeRequestStatus,
        archivePath,
        force,
        now().toISOString(),
        formatFindings,
      );
    }
    decisions.push({
      specDirectoryName: workspace.specDirectoryName,
      action: dryRun ? "would-remove" : "removed",
      reason,
      archivePath,
      formatFindings,
    });
  }
  return decisions;
}

// Exit 1 only when the repository has no run worktree at all; keeping every run is a
// normal outcome.
export function cleanupExitCode(decisions: CleanupDecision[]): number {
  return decisions.length === 0 ? 1 : 0;
}

export function formatCleanupDecision(decision: CleanupDecision): string {
  if (decision.action === "kept") return `cleanup: ${decision.specDirectoryName} — kept: ${decision.reason}`;
  const verb = decision.action === "removed" ? "archived and removed" : "would archive and remove";
  const findingLines = decision.formatFindings.map((finding) => `\n  format: ${formatSpecFormatFinding(finding)}`).join("");
  return `cleanup: ${decision.specDirectoryName} — ${verb} (${decision.reason}); archive ${decision.archivePath}${findingLines}`;
}
