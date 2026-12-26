import { execFileSync } from "node:child_process";

// gh and glab colour their output, JSON included, when CLICOLOR_FORCE or GH_FORCE_TTY is
// set, piped or not, and every caller parses that output. FORCE_COLOR goes too: it would
// override the NO_COLOR set here in tools that read both.
export function plainOutputEnvironment(parentEnvironment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { CLICOLOR_FORCE, GH_FORCE_TTY, FORCE_COLOR, ...plainEnvironment } = parentEnvironment;
  return { ...plainEnvironment, NO_COLOR: "1" };
}

export function runForgeCommand(
  command: string,
  commandArguments: string[],
  options: { workingDirectory?: string; standardInput?: string } = {},
): string {
  return execFileSync(command, commandArguments, {
    cwd: options.workingDirectory,
    stdio: "pipe",
    input: options.standardInput,
    env: plainOutputEnvironment(),
  })
    .toString()
    .trim();
}

export function originRemoteUrl(repositoryDirectory: string): string | undefined {
  try {
    return runForgeCommand("git", ["remote", "get-url", "origin"], { workingDirectory: repositoryDirectory });
  } catch {
    return undefined;
  }
}
