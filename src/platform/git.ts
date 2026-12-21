import { execFileSync } from "node:child_process";

// stderr is captured, so a failing command's own message travels in the thrown error and
// nothing reaches the terminal twice. An explicit undefined maxBuffer would lift execFileSync's
// 1 MB default altogether, so the option is set only when a caller names a size.
export function gitRawOutput(directory: string, gitArguments: string[], outputBufferBytes?: number): string {
  const bufferOption = outputBufferBytes === undefined ? {} : { maxBuffer: outputBufferBytes };
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe", ...bufferOption }).toString();
}

export function gitOutput(directory: string, gitArguments: string[]): string {
  return gitRawOutput(directory, gitArguments).trim();
}
