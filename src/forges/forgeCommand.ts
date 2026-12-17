import { execFileSync } from "node:child_process";

// The seam every forge and tracker runs its CLI through: the unit suite hands a class a spy in
// its place, so no test needs a gh, glab or curl on the PATH.
export type CommandRunner = (command: string, commandArguments: string[], options?: { workingDirectory?: string; standardInput?: string }) => string;

export function runForgeCommand(
  command: string,
  commandArguments: string[],
  options: { workingDirectory?: string; standardInput?: string } = {},
): string {
  return execFileSync(command, commandArguments, {
    cwd: options.workingDirectory,
    stdio: "pipe",
    input: options.standardInput,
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
