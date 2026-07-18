import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const runBranchPrefix = "devpipe/";

function gitInRepository(repositoryDirectory: string, gitArguments: string[]): string {
  return execFileSync("git", gitArguments, { cwd: repositoryDirectory, stdio: "pipe" })
    .toString()
    .trim();
}

export function runBranchName(specDirectoryName: string): string {
  return `${runBranchPrefix}${specDirectoryName}`;
}

export function worktreesRootForRepository(repositoryRoot: string): string {
  const repositoryPathHash = createHash("sha256").update(repositoryRoot).digest("hex").slice(0, 8);
  return join(homedir(), ".devpipe", "worktrees", `${basename(repositoryRoot)}-${repositoryPathHash}`);
}

export function reviewsRootForRepository(repositoryRoot: string): string {
  const repositoryPathHash = createHash("sha256").update(repositoryRoot).digest("hex").slice(0, 8);
  return join(homedir(), ".devpipe", "reviews", `${basename(repositoryRoot)}-${repositoryPathHash}`);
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
    .map((branchName) => new RegExp(`^${runBranchPrefix}(\\d{4})-`).exec(branchName.trim())?.[1])
    .filter((sequenceDigits): sequenceDigits is string => sequenceDigits !== undefined)
    .map(Number);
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
  const configPath = join(worktreePath, ".devpipe.json");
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
      const executionError = setupError as { stdout?: Buffer; stderr?: Buffer };
      const outputTail = `${executionError.stdout ?? ""}\n${executionError.stderr ?? ""}`
        .split("\n")
        .slice(-30)
        .join("\n");
      throw new Error(`worktree setup failed: ${setupCommand}\n${outputTail}`);
    }
  }
}
