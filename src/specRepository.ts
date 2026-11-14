import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const humanEditDiffCharacterCap = 4000;

export interface HumanSpecEdits {
  changedFiles: string[];
  diff: string;
}

function git(repositoryDirectory: string, gitArguments: string[]): string {
  return execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" }).toString().trim();
}

// Checkpoint and devpipe commits must not fail on a machine with no git identity
// configured (CI, fresh eval sandboxes); human-edit commits use the same fallback.
function identityArguments(repositoryDirectory: string): string[] {
  try {
    git(repositoryDirectory, ["config", "user.email"]);
    return [];
  } catch {
    return ["-c", "user.name=devpipe", "-c", "user.email=devpipe@localhost"];
  }
}

function commitInSpecRepository(specDirectory: string, commitMessage: string, pathspec: string[] = []): void {
  git(specDirectory, [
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
    git(specDirectory, ["diff", "--cached", "--quiet"]);
    return false;
  } catch {
    return true;
  }
}

export function specDirectoryPath(repositoryDirectory: string, specDirectoryName: string): string {
  return join(repositoryDirectory, "specs", specDirectoryName);
}

export function summaryFileRelativePath(specDirectoryName: string): string {
  return join("specs", `${specDirectoryName}.md`);
}

// info/exclude lives in the common git directory, so one line covers the checkout and
// every worktree of the repository.
export function excludeFromProject(repositoryDirectory: string, excludeLine: string): void {
  const commonGitDirectory = git(repositoryDirectory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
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
  if (existsSync(join(specDirectory, ".git"))) return;
  git(specDirectory, ["init", "--quiet"]);
  writeFileSync(join(specDirectory, ".gitignore"), "audit.log\n");
  git(specDirectory, ["add", "-A"]);
  git(specDirectory, [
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

// Commits only the named file: `git commit -- <path>` takes that path's working-tree
// content and leaves every other change — a human editing another spec mid-stage —
// uncommitted, so it is still detected as a human edit before the next stage.
export function commitSpecFile(specDirectory: string, absoluteFilePath: string, commitMessage: string): void {
  const specRelativePath = relative(canonicalPath(specDirectory), canonicalPath(absoluteFilePath));
  try {
    git(specDirectory, ["add", "--", specRelativePath]);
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
    git(specDirectory, ["add", "-A"]);
    if (hasStagedChanges(specDirectory)) commitInSpecRepository(specDirectory, commitMessage);
  } catch {}
}

// Commits only the named paths of the project repository — devpipe-authored files that
// must ride the same push as the agent's checkpoint commits. Nothing staged → false.
export function commitRepositoryPaths(repositoryDirectory: string, relativePaths: string[], commitMessage: string): boolean {
  try {
    git(repositoryDirectory, ["add", "--", ...relativePaths]);
    if (!hasStagedChanges(repositoryDirectory)) return false;
    git(repositoryDirectory, [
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
    git(repositoryDirectory, ["add", "-A"]);
    if (!hasStagedChanges(repositoryDirectory)) return false;
    git(repositoryDirectory, [...identityArguments(repositoryDirectory), "commit", "--quiet", "--no-verify", "-m", commitMessage]);
    return true;
  } catch {
    return false;
  }
}

export function uncommittedRepositoryEntries(repositoryDirectory: string): string[] {
  try {
    return git(repositoryDirectory, ["status", "--porcelain"])
      .split("\n")
      .map((statusLine) => statusLine.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

// The verdict gate reads review.md whole and REQUEST_CHANGES wins, so a second round written
// under the first could never approve. Each round therefore starts without a review.md: the
// previous one is kept beside it as review-round-N.md, and a review that dies leaves no
// verdict behind to be mistaken for its own.
export function retirePreviousReview(specDirectory: string): string | undefined {
  const reviewFilePath = join(specDirectory, "review.md");
  if (!existsSync(reviewFilePath)) return undefined;
  const retiredRoundCount = readdirSync(specDirectory).filter((fileName) => /^review-round-\d+\.md$/.test(fileName)).length;
  const retiredFileName = `review-round-${retiredRoundCount + 1}.md`;
  renameSync(reviewFilePath, join(specDirectory, retiredFileName));
  commitAllSpecChanges(specDirectory, `devpipe: retire review.md as ${retiredFileName}`);
  return retiredFileName;
}

export function isInsideDirectory(absoluteFilePath: string, directory: string): boolean {
  const relativePath = relative(canonicalPath(directory), canonicalPath(absoluteFilePath));
  return relativePath !== "" && !relativePath.startsWith("..") && !relativePath.startsWith("/");
}

// Every agent and devpipe write is committed the moment it happens, so uncommitted
// changes at a stage boundary can only be the human's.
export function collectHumanSpecEdits(specDirectory: string): HumanSpecEdits | undefined {
  if (!existsSync(join(specDirectory, ".git"))) return undefined;
  git(specDirectory, ["add", "-A"]);
  if (!hasStagedChanges(specDirectory)) return undefined;
  const changedFiles = git(specDirectory, ["diff", "--cached", "--name-only"]).split("\n").filter(Boolean);
  const diff = git(specDirectory, ["diff", "--cached"]);
  commitInSpecRepository(specDirectory, `human: edit ${changedFiles.join(", ")}`);
  return { changedFiles, diff };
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
  const specRelativePath = join("specs", specDirectoryName);
  const worktreeSpecDirectory = join(worktreeDirectory, specRelativePath);
  const checkoutSpecDirectory = join(checkoutDirectory, specRelativePath);
  if (!existsSync(worktreeSpecDirectory) && existsSync(checkoutSpecDirectory)) {
    mkdirSync(dirname(worktreeSpecDirectory), { recursive: true });
    cpSync(checkoutSpecDirectory, worktreeSpecDirectory, { recursive: true });
    rmSync(checkoutSpecDirectory, { recursive: true, force: true });
    return "moved-from-checkout";
  }
  if (git(worktreeDirectory, ["ls-files", "--", specRelativePath]) === "") return undefined;
  git(worktreeDirectory, ["rm", "-r", "-q", "--cached", "--", specRelativePath]);
  git(worktreeDirectory, [
    ...identityArguments(worktreeDirectory),
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    "devpipe: stop tracking working specs (specs/0017)",
  ]);
  return "untracked-on-branch";
}
