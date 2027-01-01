import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import {
  canonicalPath,
  checkpointCommitSubject,
  commitAllSpecChanges,
  commitRepositoryPaths,
  commitSpecFile,
  isInsideDirectory,
} from "../specification/specRepository.js";
import { createGuardrailHook, guardrailToolMatcher, toolUseOfHookInput, type WriteScope } from "./guardrails.js";
import { stringField } from "../platform/narrowing.js";
import type { StageName } from "./stages.js";

function currentTimestamp(): string {
  return new Date().toISOString();
}

function repoRelativePath(filePath: string, workingDirectory: string): string {
  return isAbsolute(filePath) ? relative(canonicalPath(workingDirectory), canonicalPath(filePath)) : filePath;
}

export function createAuditLogHook(auditLogPath: string, workingDirectory: string) {
  return async (hookInput: unknown) => {
    const writtenFilePath = stringField(toolUseOfHookInput(hookInput).toolInput, "file_path");
    const modifiedFilePath = writtenFilePath ? repoRelativePath(writtenFilePath, workingDirectory) : "unknown";
    appendFileSync(auditLogPath, `${currentTimestamp()} modified ${modifiedFilePath}\n`);
    return {};
  };
}

// Each write is committed to the repository that owns it: working spec files to the spec
// folder's own repository (specs/0017), everything else to the run's working tree.
// Only a stage that owns the repository (implement) sweeps the working tree into its
// checkpoint, so its Bash-made changes ride along. Every other stage commits just the file
// it wrote: a sweep there would ship whatever an earlier stage left behind — a reviewer's
// probe files — under the merge-request stage's name, reviewed by no one.
export function createGitCheckpointHook(
  stageName: StageName,
  workingDirectory: string,
  specDirectory: string,
  sweepWorkingTree = true,
) {
  return async (hookInput: unknown) => {
    const writtenFilePath = stringField(toolUseOfHookInput(hookInput).toolInput, "file_path");
    const absoluteFilePath = writtenFilePath
      ? isAbsolute(writtenFilePath)
        ? writtenFilePath
        : join(workingDirectory, writtenFilePath)
      : undefined;
    if (absoluteFilePath && isInsideDirectory(absoluteFilePath, specDirectory)) {
      commitSpecFile(
        specDirectory,
        absoluteFilePath,
        checkpointCommitSubject(stageName, relative(canonicalPath(specDirectory), canonicalPath(absoluteFilePath))),
      );
      return {};
    }
    const modifiedFilePath = writtenFilePath ? repoRelativePath(writtenFilePath, workingDirectory) : "files";
    if (!sweepWorkingTree) {
      if (writtenFilePath) {
        commitRepositoryPaths(workingDirectory, [modifiedFilePath], checkpointCommitSubject(stageName, modifiedFilePath));
      }
      return {};
    }
    // --no-verify keeps target-repo commit hooks from failing a checkpoint
    // mid-run; the swallowed catch covers git exiting non-zero when the
    // write left nothing staged (e.g. rewriting identical content).
    try {
      execFileSync("git", ["add", "-A"], { cwd: workingDirectory });
      execFileSync(
        "git",
        ["commit", "-m", checkpointCommitSubject(stageName, modifiedFilePath), "--no-verify"],
        { cwd: workingDirectory },
      );
    } catch {
      return {};
    }
    return {};
  };
}

// Agents sometimes write spec files through Bash (heredocs, sed), which the Edit|Write
// checkpoint never sees; uncommitted, those writes would read as human edits. Only a
// command naming this run's spec folder commits, so an unrelated Bash call cannot sweep
// a human edit made at the same moment into an agent checkpoint.
export function createBashSpecCheckpointHook(stageName: StageName, specDirectory: string) {
  return async (hookInput: unknown) => {
    const bashCommand = stringField(toolUseOfHookInput(hookInput).toolInput, "command") ?? "";
    if (bashCommand.includes(basename(specDirectory))) {
      commitAllSpecChanges(specDirectory, checkpointCommitSubject(stageName, "spec files written via Bash"));
    }
    return {};
  };
}

export function buildStageHooks(
  stageName: StageName,
  workingDirectory: string,
  specDirectory: string,
  writeScope: WriteScope,
  gitCheckpointEnabled = true,
): Record<string, HookCallbackMatcher[]> {
  const postToolUseHooks = [createAuditLogHook(join(specDirectory, "audit.log"), workingDirectory)];
  if (gitCheckpointEnabled) {
    postToolUseHooks.push(
      createGitCheckpointHook(stageName, workingDirectory, specDirectory, writeScope === "repository"),
    );
  }
  return {
    PreToolUse: [
      {
        matcher: guardrailToolMatcher,
        hooks: [createGuardrailHook({ stageName, workingDirectory, specDirectory, writeScope })],
      },
    ],
    PostToolUse: [
      {
        matcher: "Edit|Write",
        hooks: postToolUseHooks,
      },
      ...(gitCheckpointEnabled
        ? [{ matcher: "Bash", hooks: [createBashSpecCheckpointHook(stageName, specDirectory)] }]
        : []),
    ],
  };
}
