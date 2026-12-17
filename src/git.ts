import { execFileSync } from "node:child_process";

// stderr is captured, so a failing command's own message travels in the thrown error and
// nothing reaches the terminal twice.
export function gitRawOutput(directory: string, gitArguments: string[]): string {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString();
}

export function gitOutput(directory: string, gitArguments: string[]): string {
  return gitRawOutput(directory, gitArguments).trim();
}
