import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";

function currentTimestamp(): string {
  return new Date().toISOString();
}

function repoRelativePath(filePath: string, workingDirectory: string): string {
  return isAbsolute(filePath) ? relative(workingDirectory, filePath) : filePath;
}

export function createAuditLogHook(auditLogPath: string, workingDirectory: string) {
  return async (hookInput: unknown) => {
    const toolInput = (hookInput as { tool_input?: { file_path?: string } }).tool_input;
    const modifiedFilePath = toolInput?.file_path
      ? repoRelativePath(toolInput.file_path, workingDirectory)
      : "unknown";
    appendFileSync(auditLogPath, `${currentTimestamp()} modified ${modifiedFilePath}\n`);
    return {};
  };
}

export function createGitCheckpointHook(stageName: string, workingDirectory: string) {
  return async (hookInput: unknown) => {
    const toolInput = (hookInput as { tool_input?: { file_path?: string } }).tool_input;
    const modifiedFilePath = toolInput?.file_path
      ? repoRelativePath(toolInput.file_path, workingDirectory)
      : "files";
    // --no-verify keeps target-repo commit hooks from failing a checkpoint
    // mid-run; the swallowed catch covers git exiting non-zero when the
    // write left nothing staged (e.g. rewriting identical content).
    try {
      execFileSync("git", ["add", "-A"], { cwd: workingDirectory });
      execFileSync(
        "git",
        ["commit", "-m", `agent(${stageName}): checkpoint ${modifiedFilePath}`, "--no-verify"],
        { cwd: workingDirectory },
      );
    } catch {
      return {};
    }
    return {};
  };
}

export function buildStageHooks(
  stageName: string,
  workingDirectory: string,
  auditLogPath: string,
  gitCheckpointEnabled = true,
): Record<string, HookCallbackMatcher[]> {
  const postToolUseHooks = [createAuditLogHook(auditLogPath, workingDirectory)];
  if (gitCheckpointEnabled) postToolUseHooks.push(createGitCheckpointHook(stageName, workingDirectory));
  return {
    PostToolUse: [
      {
        matcher: "Edit|Write",
        hooks: postToolUseHooks,
      },
    ],
  };
}
