import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { gitOutput } from "../platform/git.js";
import { edgesFileName, reviewFileName, reviewMapFileNames } from "./specFileNames.js";

const humanEditDiffCharacterCap = 4000;

// changedFiles and diff are what the next stage is told; unannouncedFiles were committed as the
// human's too, but are code-owned records no stage acts on (edges.md, specs/0046).
export interface HumanSpecEdits {
  changedFiles: string[];
  diff: string;
  unannouncedFiles?: string[];
}

const unannouncedHumanEditFileNames = [edgesFileName];

// One builder and one parser for the checkpoint subject (principle 6): observations harvest
// reads a line's writer back from these subjects through git blame, so they change together.
export function checkpointCommitSubject(stageName: string, checkpointWhat: string): string {
  return `agent(${stageName}): checkpoint ${checkpointWhat}`;
}

const checkpointCommitSubjectPattern = /^agent\(([^()\s]+)\): checkpoint /;

export function stageNameOfCheckpointCommit(commitSubject: string): string | undefined {
  return checkpointCommitSubjectPattern.exec(commitSubject)?.[1];
}

// Checkpoint and devpipe commits must not fail on a machine with no git identity
// configured (CI, fresh eval sandboxes); human-edit commits use the same fallback.
function identityArguments(repositoryDirectory: string): string[] {
  try {
    gitOutput(repositoryDirectory, ["config", "user.email"]);
    return [];
  } catch {
    return ["-c", "user.name=devpipe", "-c", "user.email=devpipe@localhost"];
  }
}

function commitInSpecRepository(specDirectory: string, commitMessage: string, pathspec: string[] = []): void {
  gitOutput(specDirectory, [
    ...identityArguments(specDirectory),
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    commitMessage,
    ...(pathspec.length > 0 ? ["--", ...pathspec] : []),
  ]);
}

function hasStagedChanges(specDirectory: string): boolean {
  try {
    gitOutput(specDirectory, ["diff", "--cached", "--quiet"]);
    return false;
  } catch {
    return true;
  }
}

// Since git 2.56 a commit can return while its detached `git maintenance run --auto` still
// holds a lock file in .git/objects; a folder copy that lists the lock and finds it gone
// fails with ENOENT. A spec repository holds a few small files and never needs maintenance.
// The config file is named outright: a plain `git config` in a folder whose .git is not a valid
// repository walks up and would write the setting into the project repository instead.
// Best-effort: a stale config.lock blocks only config writes, and the archive copy's own
// lock-file filter still stands, so a failed write must not stop a resume or a cleanup.
function disableBackgroundMaintenance(specDirectory: string): void {
  try {
    gitOutput(specDirectory, ["config", "--file", join(specDirectory, ".git", "config"), "maintenance.auto", "false"]);
  } catch {}
}

// Any git process still at work in the spec repository (a stage's, the human's) takes and drops
// lock files the same way; none belongs in an archive. Only inside .git: a yarn.lock or
// Gemfile.lock set aside under stage-leftovers/ is spec content.
function archiveCopyFilter(specDirectory: string): (sourcePath: string) => boolean {
  const gitDirectoryPrefix = join(specDirectory, ".git") + sep;
  return (sourcePath) => !(sourcePath.startsWith(gitDirectoryPrefix) && sourcePath.endsWith(".lock"));
}

export const specsDirectoryName = "specs";

export function specDirectoryPath(repositoryDirectory: string, specDirectoryName: string): string {
  return join(repositoryDirectory, specsDirectoryName, specDirectoryName);
}

export function summaryFileRelativePath(specDirectoryName: string): string {
  return join(specsDirectoryName, `${specDirectoryName}.md`);
}

// info/exclude lives in the common git directory, so one line covers the checkout and
// every worktree of the repository.
export function excludeFromProject(repositoryDirectory: string, excludeLine: string): void {
  const commonGitDirectory = gitOutput(repositoryDirectory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const excludeFilePath = join(commonGitDirectory, "info", "exclude");
  const existingExcludes = existsSync(excludeFilePath) ? readFileSync(excludeFilePath, "utf8") : "";
  if (existingExcludes.split("\n").includes(excludeLine)) return;
  mkdirSync(dirname(excludeFilePath), { recursive: true });
  const separator = existingExcludes === "" || existingExcludes.endsWith("\n") ? "" : "\n";
  appendFileSync(excludeFilePath, `${separator}${excludeLine}\n`);
}

// Creates (or adopts an existing) working spec folder as its own git repository and keeps
// the project repository from ever tracking it. Adopting commits whatever is already there
// — a pre-baked eval spec or a pre-0017 folder just untracked — as the baseline.
export function ensureSpecRepository(repositoryDirectory: string, specDirectory: string): void {
  mkdirSync(specDirectory, { recursive: true });
  excludeFromProject(repositoryDirectory, `/specs/${basename(specDirectory)}/`);
  if (existsSync(join(specDirectory, ".git"))) {
    disableBackgroundMaintenance(specDirectory);
    return;
  }
  gitOutput(specDirectory, ["init", "--quiet"]);
  disableBackgroundMaintenance(specDirectory);
  writeFileSync(join(specDirectory, ".gitignore"), "audit.log\n");
  gitOutput(specDirectory, ["add", "-A"]);
  gitOutput(specDirectory, [
    ...identityArguments(specDirectory),
    "commit",
    "--quiet",
    "--no-verify",
    "--allow-empty",
    "-m",
    "devpipe: start working spec repository",
  ]);
}

export function writeSpecFile(specDirectory: string, fileName: string, fileContent: string): void {
  writeFileSync(join(specDirectory, fileName), fileContent);
  commitSpecFile(specDirectory, join(specDirectory, fileName), `devpipe: write ${fileName}`);
}

export function readSpecArtifact(specDirectory: string, artifactFileName: string): string {
  const artifactPath = join(specDirectory, artifactFileName);
  return existsSync(artifactPath) ? readFileSync(artifactPath, "utf8") : "";
}

// A code-written spec file commits on write, so it is the human's when it is dirty or its last
// commit is anything else: a committed `human: edit …` or an agent checkpoint. Read-only, so
// the next stage still announces the edit. A git failure reads as edited: the file is
// respected, never overwritten by a fresh decision.
export function specFileEditedSinceCodeWrote(specDirectory: string, fileName: string): boolean {
  try {
    if (gitOutput(specDirectory, ["status", "--porcelain", "--", fileName]) !== "") return true;
    return gitOutput(specDirectory, ["log", "-1", "--format=%s", "--", fileName]) !== `devpipe: write ${fileName}`;
  } catch {
    return true;
  }
}

// A code-written file left dirty is the human's: committed under their name before code writes
// over it, so the write's own commit never absorbs the edit.
export function commitHumanEditOf(specDirectory: string, fileName: string): void {
  try {
    if (gitOutput(specDirectory, ["status", "--porcelain", "--", fileName]) === "") return;
  } catch {
    return;
  }
  commitSpecFile(specDirectory, join(specDirectory, fileName), `human: edit ${fileName}`);
}

// Commits only the named file: `git commit -- <path>` takes that path's working-tree
// content and leaves every other change — a human editing another spec mid-stage —
// uncommitted, so it is still detected as a human edit before the next stage.
export function commitSpecFile(specDirectory: string, absoluteFilePath: string, commitMessage: string): void {
  const specRelativePath = relative(canonicalPath(specDirectory), canonicalPath(absoluteFilePath));
  try {
    gitOutput(specDirectory, ["add", "--", specRelativePath]);
    if (!hasStagedChanges(specDirectory)) return;
    commitInSpecRepository(specDirectory, commitMessage, [specRelativePath]);
  } catch {}
}

// Agents report resolved paths (/private/var/… on macOS) while devpipe may hold the
// symlinked spelling (/var/…); comparing unresolved strings misroutes the write.
export function canonicalPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

export function commitAllSpecChanges(specDirectory: string, commitMessage: string): void {
  try {
    gitOutput(specDirectory, ["add", "-A"]);
    if (hasStagedChanges(specDirectory)) commitInSpecRepository(specDirectory, commitMessage);
  } catch {}
}

// Commits only the named paths of the project repository — devpipe-authored files that
// must ride the same push as the agent's checkpoint commits. Nothing staged → false.
export function commitRepositoryPaths(repositoryDirectory: string, relativePaths: string[], commitMessage: string): boolean {
  try {
    gitOutput(repositoryDirectory, ["add", "--", ...relativePaths]);
    if (!hasStagedChanges(repositoryDirectory)) return false;
    gitOutput(repositoryDirectory, [
      ...identityArguments(repositoryDirectory),
      "commit",
      "--quiet",
      "--no-verify",
      "-m",
      commitMessage,
      "--",
      ...relativePaths,
    ]);
    return true;
  } catch {
    return false;
  }
}

// Everything the stage changed outside Edit/Write — generated files, a lockfile, renames,
// deletions — committed at the stage boundary, so the reviewer's diff and the push carry
// the tree that validation ran against.
export function commitAllRepositoryChanges(repositoryDirectory: string, commitMessage: string): boolean {
  try {
    gitOutput(repositoryDirectory, ["add", "-A"]);
    if (!hasStagedChanges(repositoryDirectory)) return false;
    gitOutput(repositoryDirectory, [...identityArguments(repositoryDirectory), "commit", "--quiet", "--no-verify", "-m", commitMessage]);
    return true;
  } catch {
    return false;
  }
}

export function uncommittedRepositoryEntries(repositoryDirectory: string): string[] {
  try {
    return gitOutput(repositoryDirectory, ["status", "--porcelain"])
      .split("\n")
      .map((statusLine) => statusLine.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function repositoryHeadSha(repositoryDirectory: string): string | undefined {
  try {
    return gitOutput(repositoryDirectory, ["rev-parse", "HEAD"]);
  } catch {
    return undefined;
  }
}

const stageLeftoversDirectoryName = "stage-leftovers";

// The after-stage check for a stage that does not own the repository: whatever it changed
// in the working tree — by any means, interpreters included, which no command deny list can
// see — is moved out and the tree put back as the stage found it. Nothing is thrown away:
// new files go to the spec folder under stage-leftovers/<stage>/, edits to tracked files
// become <stage>.patch beside them (a reviewer's probe test is evidence worth keeping).
// Entries already present before the stage are never touched, so a later implement
// checkpoint has nothing of a reviewer's to sweep up, and cleanup sees a clean worktree.
export function setAsideStageLeftovers(
  repositoryDirectory: string,
  specDirectory: string,
  stageName: string,
  entriesBeforeStage: string[],
): string[] {
  const statusPath = (statusEntry: string) => statusEntry.replace(/^\S+\s+/, "").replace(/^"|"$/g, "");
  const newEntries = () =>
    uncommittedRepositoryEntries(repositoryDirectory).filter((statusEntry) => !entriesBeforeStage.includes(statusEntry));
  const leftoverPaths = newEntries().map(statusPath);
  if (leftoverPaths.length === 0) return [];
  const leftoversDirectory = join(specDirectory, stageLeftoversDirectoryName);
  try {
    // Unstaging first reduces every entry to one of two shapes: untracked, or a tracked
    // file that differs from HEAD.
    gitOutput(repositoryDirectory, ["reset", "--quiet", "--", ...leftoverPaths]);
  } catch {}
  const trackedPaths: string[] = [];
  for (const statusEntry of newEntries()) {
    const relativePath = statusPath(statusEntry);
    if (!statusEntry.startsWith("??")) {
      trackedPaths.push(relativePath);
      continue;
    }
    const destinationPath = join(leftoversDirectory, stageName, relativePath);
    rmSync(destinationPath, { recursive: true, force: true });
    mkdirSync(dirname(destinationPath), { recursive: true });
    renameSync(join(repositoryDirectory, relativePath), destinationPath);
  }
  if (trackedPaths.length > 0) {
    mkdirSync(leftoversDirectory, { recursive: true });
    const patchText = execFileSync("git", ["diff", "HEAD", "--", ...trackedPaths], { cwd: repositoryDirectory, stdio: "pipe" });
    writeFileSync(join(leftoversDirectory, `${stageName}.patch`), patchText);
    gitOutput(repositoryDirectory, ["checkout", "HEAD", "--", ...trackedPaths]);
  }
  commitAllSpecChanges(specDirectory, `devpipe: set aside what ${stageName} left in the worktree`);
  return leftoverPaths;
}

// The verdict gate reads review.md whole and REQUEST_CHANGES wins, so a second round written
// under the first could never approve. Each round therefore starts without a review.md: the
// previous one is kept beside it as review-round-N.md, and a review that dies leaves no
// verdict behind to be mistaken for its own. The review map retires with it under the same N
// (review-tier-1-round-N.md …), even when review.md is absent, so a stale map never describes
// a newer diff. N is the highest retired round plus one, read over every retired name: a
// round that retired only map files must not hand its number to the next round's review.md.
export function retirePreviousReview(specDirectory: string): string[] {
  const roundFileNames = unretiredReviewRoundFileNames(specDirectory);
  if (roundFileNames.length === 0) return [];
  const roundNumber = highestRetiredReviewRound(specDirectory) + 1;
  const retiredFileNames = roundFileNames.map((fileName) => fileName.replace(/\.md$/, `-round-${roundNumber}.md`));
  roundFileNames.forEach((fileName, index) => {
    renameSync(join(specDirectory, fileName), join(specDirectory, retiredFileNames[index]));
  });
  commitAllSpecChanges(specDirectory, `devpipe: retire review round ${roundNumber} as ${retiredFileNames.join(", ")}`);
  return retiredFileNames;
}

function highestRetiredReviewRound(specDirectory: string): number {
  const retiredRoundNumbers = readdirSync(specDirectory)
    .map((fileName) => /^review(?:-tier-\d|-coverage)?-round-(\d+)\.md$/.exec(fileName)?.[1])
    .filter((roundDigits): roundDigits is string => roundDigits !== undefined)
    .map(Number);
  return Math.max(0, ...retiredRoundNumbers);
}

function unretiredReviewRoundFileNames(specDirectory: string): string[] {
  return [reviewFileName, ...reviewMapFileNames].filter((fileName) => existsSync(join(specDirectory, fileName)));
}

// The round a review about to start is on (specs/0046 AC7). Read before retirePreviousReview
// runs, so a previous round still sitting unretired counts as one more retired round.
export function upcomingReviewRoundNumber(specDirectory: string): number {
  return highestRetiredReviewRound(specDirectory) + 1 + (unretiredReviewRoundFileNames(specDirectory).length > 0 ? 1 : 0);
}

export function isInsideDirectory(absoluteFilePath: string, directory: string): boolean {
  const relativePath = relative(canonicalPath(directory), canonicalPath(absoluteFilePath));
  return relativePath !== "" && !relativePath.startsWith("..") && !relativePath.startsWith("/");
}

// Every agent and devpipe write is committed the moment it happens, so uncommitted
// changes at a stage boundary can only be the human's.
export function collectHumanSpecEdits(specDirectory: string): HumanSpecEdits | undefined {
  if (!existsSync(join(specDirectory, ".git"))) return undefined;
  gitOutput(specDirectory, ["add", "-A"]);
  if (!hasStagedChanges(specDirectory)) return undefined;
  const committedFiles = gitOutput(specDirectory, ["diff", "--cached", "--name-only"]).split("\n").filter(Boolean);
  const changedFiles = committedFiles.filter((fileName) => !unannouncedHumanEditFileNames.includes(fileName));
  const unannouncedFiles = committedFiles.filter((fileName) => unannouncedHumanEditFileNames.includes(fileName));
  const diff =
    changedFiles.length > 0
      ? gitOutput(specDirectory, ["diff", "--cached", "--", ...unannouncedHumanEditFileNames.map((fileName) => `:(exclude)${fileName}`)])
      : "";
  commitInSpecRepository(specDirectory, `human: edit ${committedFiles.join(", ")}`);
  return { changedFiles, diff, ...(unannouncedFiles.length > 0 ? { unannouncedFiles } : {}) };
}

// Replaces the archive whole, never overlays it: a file gone from the spec folder is gone
// from the archive. The copy lands in a staging sibling and swaps in by rename, so a copy
// failing midway leaves the previous archive intact. Sibling names start with a dot so
// they never match the NNNN- pattern that spec numbering counts in the archive root.
export function archiveSpecFolder(specDirectory: string, archivePath: string): void {
  if (existsSync(join(specDirectory, ".git"))) disableBackgroundMaintenance(specDirectory);
  collectHumanSpecEdits(specDirectory);
  const archiveRoot = dirname(archivePath);
  const stagingPath = join(archiveRoot, `.${basename(archivePath)}.staging`);
  const previousPath = join(archiveRoot, `.${basename(archivePath)}.previous`);
  mkdirSync(archiveRoot, { recursive: true });
  rmSync(stagingPath, { recursive: true, force: true });
  rmSync(previousPath, { recursive: true, force: true });
  cpSync(specDirectory, stagingPath, { recursive: true, filter: archiveCopyFilter(specDirectory) });
  if (existsSync(archivePath)) renameSync(archivePath, previousPath);
  renameSync(stagingPath, archivePath);
  rmSync(previousPath, { recursive: true, force: true });
}

export function humanEditNotice(humanSpecEdits: HumanSpecEdits, specDirectory: string): string {
  const fileList = humanSpecEdits.changedFiles.map((fileName) => `${specDirectory}/${fileName}`).join(", ");
  const diffSection =
    humanSpecEdits.diff.length <= humanEditDiffCharacterCap
      ? `\n\nThe edits:\n${humanSpecEdits.diff}`
      : " The diff is too long to include; re-read the files.";
  return (
    `The human edited these spec files since the last stage: ${fileList}. Their edits are ` +
    `authoritative — re-read those files before acting and follow them where they differ ` +
    `from anything you expected.${diffSection}\n\n`
  );
}

export type LegacySpecMigration = "untracked-on-branch" | "moved-from-checkout";

// Brings an earlier run's spec folder into the current layout: inside the worktree,
// untracked by the branch. Pre-0017 runs tracked it on the branch — untracking is one
// commit on top, history is never rewritten. Runs from 0017's first cut kept it in the
// developer's checkout — it moves into the worktree, where the change is reviewed.
export function migrateLegacySpecLayout(
  checkoutDirectory: string,
  worktreeDirectory: string,
  specDirectoryName: string,
): LegacySpecMigration | undefined {
  const specRelativePath = join(specsDirectoryName, specDirectoryName);
  const worktreeSpecDirectory = join(worktreeDirectory, specRelativePath);
  const checkoutSpecDirectory = join(checkoutDirectory, specRelativePath);
  if (!existsSync(worktreeSpecDirectory) && existsSync(checkoutSpecDirectory)) {
    mkdirSync(dirname(worktreeSpecDirectory), { recursive: true });
    cpSync(checkoutSpecDirectory, worktreeSpecDirectory, { recursive: true });
    rmSync(checkoutSpecDirectory, { recursive: true, force: true });
    return "moved-from-checkout";
  }
  if (gitOutput(worktreeDirectory, ["ls-files", "--", specRelativePath]) === "") return undefined;
  gitOutput(worktreeDirectory, ["rm", "-r", "-q", "--cached", "--", specRelativePath]);
  gitOutput(worktreeDirectory, [
    ...identityArguments(worktreeDirectory),
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    "devpipe: stop tracking working specs (specs/0017)",
  ]);
  return "untracked-on-branch";
}
