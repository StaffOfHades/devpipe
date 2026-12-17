import { execFileSync } from "node:child_process";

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
