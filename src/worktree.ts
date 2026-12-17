import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { interruptSignalOfChildError, RunInterruptedError } from "./runInterruption.js";

const runBranchPrefix = "devpipe/";
export const devpipeConfigFileName = ".devpipe.json";

function gitInRepository(repositoryDirectory: string, gitArguments: string[]): string {
  return execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" })
    .toString()
    .trim();
}

export function runBranchName(specDirectoryName: string): string {
  return `${runBranchPrefix}${specDirectoryName}`;
}

export function specDirectoryNameFromRunBranch(branchName: string): string | undefined {
  return branchName.startsWith(runBranchPrefix) ? branchName.slice(runBranchPrefix.length) : undefined;
}

// Everything devpipe keeps outside target repositories lives here; the unit suite points
// DEVPIPE_HOME at a temp directory so worktrees and archives never land under ~/.devpipe.
export function devpipeHomeDirectory(): string {
  return process.env.DEVPIPE_HOME ?? join(homedir(), ".devpipe");
}

function repositoryWorkspaceRoot(workspaceKind: "worktrees" | "reviews" | "archive", repositoryRoot: string): string {
  const repositoryPathHash = createHash("sha256").update(repositoryRoot).digest("hex").slice(0, 8);
  return join(devpipeHomeDirectory(), workspaceKind, `${basename(repositoryRoot)}-${repositoryPathHash}`);
}

export function worktreesRootForRepository(repositoryRoot: string): string {
  return repositoryWorkspaceRoot("worktrees", repositoryRoot);
}

export function reviewsRootForRepository(repositoryRoot: string): string {
  return repositoryWorkspaceRoot("reviews", repositoryRoot);
}

export function archiveRootForRepository(repositoryRoot: string): string {
  return repositoryWorkspaceRoot("archive", repositoryRoot);
}

function runSequenceNumber(runName: string): number | undefined {
  const sequenceDigits = /^(\d{4})-/.exec(runName.trim())?.[1];
  return sequenceDigits === undefined ? undefined : Number(sequenceDigits);
}

export function existingRunBranchNumbers(repositoryRoot: string): number[] {
  const branchListOutput = gitInRepository(repositoryRoot, [
    "branch",
    "--list",
    `${runBranchPrefix}*`,
    "--format=%(refname:short)",
  ]);
  return branchListOutput
    .split("\n")
    .map((branchName) => specDirectoryNameFromRunBranch(branchName.trim()))
    .map((specDirectoryName) => (specDirectoryName === undefined ? undefined : runSequenceNumber(specDirectoryName)))
    .filter((sequenceNumber): sequenceNumber is number => sequenceNumber !== undefined);
}

// A cleaned-up run keeps its number through its archive folder: reusing it would collide
// there even when the run never merged and left no summary on the main branch.
export function archivedRunNumbers(repositoryRoot: string): number[] {
  const archiveRoot = archiveRootForRepository(repositoryRoot);
  if (!existsSync(archiveRoot)) return [];
  return readdirSync(archiveRoot)
    .map(runSequenceNumber)
    .filter((sequenceNumber): sequenceNumber is number => sequenceNumber !== undefined);
}

export interface RunWorktree {
  worktreePath: string;
  worktreeAdded: boolean;
}

export function ensureRunWorktree(repositoryRoot: string, specDirectoryName: string): RunWorktree {
  const worktreePath = join(worktreesRootForRepository(repositoryRoot), specDirectoryName);
  if (existsSync(join(worktreePath, ".git"))) return { worktreePath, worktreeAdded: false };

  mkdirSync(dirname(worktreePath), { recursive: true });
  gitInRepository(repositoryRoot, ["worktree", "prune"]);
  const branchName = runBranchName(specDirectoryName);
  const branchExists =
    gitInRepository(repositoryRoot, ["branch", "--list", branchName, "--format=%(refname:short)"]) !== "";
  if (branchExists) {
    gitInRepository(repositoryRoot, ["worktree", "add", worktreePath, branchName]);
  } else {
    gitInRepository(repositoryRoot, ["worktree", "add", "-b", branchName, worktreePath, "HEAD"]);
  }
  return { worktreePath, worktreeAdded: true };
}

export function runWorktreeSetupCommands(worktreePath: string): void {
  const configPath = join(worktreePath, devpipeConfigFileName);
  if (!existsSync(configPath)) return;
  let setupCommands: string[] = [];
  try {
    const parsedConfig = JSON.parse(readFileSync(configPath, "utf8"));
    setupCommands = Array.isArray(parsedConfig.setupCommands) ? parsedConfig.setupCommands : [];
  } catch {
    return;
  }
  for (const setupCommand of setupCommands) {
    try {
      execSync(setupCommand, { cwd: worktreePath, stdio: "pipe" });
      console.log(`worktree setup: pass — ${setupCommand}`);
    } catch (setupError) {
      const interruptSignal = interruptSignalOfChildError(setupError);
      if (interruptSignal !== undefined) throw new RunInterruptedError(interruptSignal, "setup");
      const executionError = setupError as { stdout?: Buffer; stderr?: Buffer };
      const outputTail = `${executionError.stdout ?? ""}\n${executionError.stderr ?? ""}`
        .split("\n")
        .slice(-30)
        .join("\n");
      throw new Error(`worktree setup failed: ${setupCommand}\n${outputTail}`);
    }
  }
}
