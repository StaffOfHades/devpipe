import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { canonicalPath, summaryFileRelativePath } from "./specRepository.js";

// What a stage may write with Write/Edit. Bash writes are bounded only by the
// command deny list below — the shell cannot be path-scoped reliably.
export type WriteScope = "spec-folder" | "spec-folder-and-summary" | "repository";

export interface GuardrailContext {
  stageName: string;
  workingDirectory: string;
  specDirectory: string;
  writeScope: WriteScope;
}

export const guardrailToolMatcher = "Bash|Write|Edit|MultiEdit|NotebookEdit";

// A file that does not exist yet cannot be realpath'd, so canonicalize its nearest
// existing ancestor and re-append the rest; otherwise a /var vs /private/var spelling
// mismatch on macOS would misjudge every new file.
function canonicalizeForComparison(filePath: string): string {
  const trailingSegments: string[] = [];
  let existingAncestor = filePath;
  while (!existsSync(existingAncestor)) {
    const parentDirectory = dirname(existingAncestor);
    if (parentDirectory === existingAncestor) break;
    trailingSegments.unshift(basename(existingAncestor));
    existingAncestor = parentDirectory;
  }
  return join(canonicalPath(existingAncestor), ...trailingSegments);
}

function isWithin(filePath: string, directory: string): boolean {
  const relativePath = relative(canonicalizeForComparison(directory), canonicalizeForComparison(filePath));
  return relativePath !== "" && !relativePath.startsWith("..") && !isAbsolute(relativePath);
}

function isSamePath(filePathA: string, filePathB: string): boolean {
  return canonicalizeForComparison(filePathA) === canonicalizeForComparison(filePathB);
}

function absoluteFromWorkingDirectory(filePath: string, workingDirectory: string): string {
  const expandedPath = filePath.startsWith("~/") ? join(homedir(), filePath.slice(2)) : filePath;
  return isAbsolute(expandedPath) ? expandedPath : resolve(workingDirectory, expandedPath);
}

// Files no stage may touch through any tool: the permission and hook configuration the
// stage runs under, the validation commands the validate gate executes, and the git
// metadata. Editing any of these is how an agent would grant itself what the run denies.
// Skills under .claude/skills stay writable: they are durable assets a run may improve
// (devpipe working on itself), and a skill cannot widen what `tools` and the hook deny.
function protectedPathReason(absoluteFilePath: string, workingDirectory: string): string | undefined {
  const claudeConfigDirectory = join(workingDirectory, ".claude");
  const protectedClaudeEntries = [
    join(claudeConfigDirectory, "settings.json"),
    join(claudeConfigDirectory, "settings.local.json"),
    join(claudeConfigDirectory, "hooks"),
  ];
  if (
    isSamePath(absoluteFilePath, claudeConfigDirectory) ||
    protectedClaudeEntries.some((entry) => isSamePath(absoluteFilePath, entry) || isWithin(absoluteFilePath, entry))
  ) {
    return ".claude/settings*.json and .claude/hooks are read-only for stages";
  }
  if (isSamePath(absoluteFilePath, join(workingDirectory, ".devpipe.json"))) {
    return ".devpipe.json (validation commands, tracker config) is read-only for stages";
  }
  const gitEntry = join(workingDirectory, ".git");
  if (isSamePath(absoluteFilePath, gitEntry) || isWithin(absoluteFilePath, gitEntry)) {
    return ".git is read-only for stages";
  }
  return undefined;
}

export function fileWriteDenialReason(filePath: string, context: GuardrailContext): string | undefined {
  const absoluteFilePath = absoluteFromWorkingDirectory(filePath, context.workingDirectory);
  const protectedReason = protectedPathReason(absoluteFilePath, context.workingDirectory);
  if (protectedReason) return protectedReason;
  const insideSpecFolder = isWithin(absoluteFilePath, context.specDirectory);
  switch (context.writeScope) {
    case "spec-folder":
      return insideSpecFolder ? undefined : `the ${context.stageName} stage writes only inside ${context.specDirectory}`;
    case "spec-folder-and-summary": {
      const summaryFilePath = join(context.workingDirectory, summaryFileRelativePath(basename(context.specDirectory)));
      if (insideSpecFolder || isSamePath(absoluteFilePath, summaryFilePath)) return undefined;
      return `the ${context.stageName} stage writes only inside ${context.specDirectory} and ${summaryFilePath}`;
    }
    case "repository": {
      if (insideSpecFolder) {
        return basename(absoluteFilePath) === "implementation-notes.md"
          ? undefined
          : `the ${context.stageName} stage may write only implementation-notes.md inside ${context.specDirectory}`;
      }
      if (isWithin(absoluteFilePath, context.workingDirectory)) return undefined;
      return `the ${context.stageName} stage writes only inside ${context.workingDirectory}`;
    }
  }
}

// Shell parsing here is deliberately shallow: commands are split at the pipeline and
// list operators, each segment is judged by its first word and its arguments. The aim
// is to catch what an agent does on purpose or by habit, not to defeat obfuscation —
// the worktree, not this list, is the isolation boundary.
// Newlines and a lone `&` separate commands as surely as `;` does, and a multi-line command
// is ordinary agent habit; `$(` and backticks open a command of their own. The lookarounds
// keep redirections (`2>&1`, `&>`) in one piece.
function commandSegments(command: string): string[] {
  return command
    .split(/\|\||&&|;|\||\n|\$\(|`|(?<![>&])&(?![>&])/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "");
}

function segmentWords(segment: string): string[] {
  const words = segment
    .split(/\s+/)
    .map((word) => word.replace(/^["'({]+|["')}]+$/g, ""))
    .filter((word) => word !== "");
  // The command that runs is the one behind assignments, wrappers and shell keywords; a
  // shell or xargs wrapper also drops its own flags (`bash -c 'git push'`).
  while (words.length > 0) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || commandPrefixWords.has(words[0])) {
      words.shift();
    } else if (commandRunnerWords.has(words[0])) {
      words.shift();
      while (words.length > 0 && words[0].startsWith("-")) words.shift();
    } else {
      break;
    }
  }
  return words;
}

const commandPrefixWords = new Set(["sudo", "env", "time", "nohup", "command", "exec", "then", "do", "else", "!"]);
const commandRunnerWords = new Set(["bash", "sh", "zsh", "eval", "xargs"]);
const fileWritingTools = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const networkCommands = new Set(["curl", "wget", "ssh", "scp", "sftp", "nc", "ncat", "telnet"]);
const forgeReadOnlyVerbs = new Set(["view", "list", "status", "diff", "checks", "search", "get", "show"]);
const forgeApiWriteFlagPattern = /^(-X|--method|-f|-F|--field|--raw-field|--input)$/;
const shellWriteOperatorPattern = /(^|[^<])>|\btee\b|\bsed\s+-[a-zA-Z]*i|\bmv\b|\bcp\b|\brm\b|\bchmod\b|\bln\b|\btruncate\b/;
const protectedConfigNamePattern = /\.claude\/settings|\.claude\/hooks|\.devpipe\.json/;

function removalDenialReason(words: string[], context: GuardrailContext): string | undefined {
  const pathArguments = words.slice(1).filter((word) => !word.startsWith("-"));
  for (const pathArgument of pathArguments) {
    if (pathArgument.includes("$")) return `rm with an unexpanded variable (${pathArgument}) cannot be checked against the worktree`;
    const absoluteTarget = absoluteFromWorkingDirectory(pathArgument, context.workingDirectory);
    const protectedReason = protectedPathReason(absoluteTarget, context.workingDirectory);
    if (protectedReason) return protectedReason;
    if (isSamePath(absoluteTarget, context.specDirectory) || isWithin(absoluteTarget, context.specDirectory)) {
      return `the working spec folder ${context.specDirectory} is never removed by a stage`;
    }
    if (!isWithin(absoluteTarget, context.workingDirectory)) return `rm outside the worktree (${pathArgument}) is not allowed`;
  }
  return undefined;
}

function forgeCliDenialReason(words: string[]): string | undefined {
  const [cliName, resource, verb, ...rest] = words;
  if (resource === "api") {
    return [verb, ...rest].some((word) => forgeApiWriteFlagPattern.test(word))
      ? `${cliName} api with a write method or body is reserved for devpipe's publish step`
      : undefined;
  }
  if (verb !== undefined && forgeReadOnlyVerbs.has(verb)) return undefined;
  return `${cliName} ${resource ?? ""} ${verb ?? ""} writes to the forge; only read verbs are available to stages`.replace(/\s+/g, " ").trim();
}

export function bashDenialReason(command: string, context: GuardrailContext): string | undefined {
  for (const segment of commandSegments(command)) {
    const words = segmentWords(segment);
    if (words.length === 0) continue;
    const [commandName] = words;
    if (commandName === "git") {
      if (words.includes("push")) return "git push is reserved for devpipe's publish step";
      if (words.includes("worktree") && (words.includes("remove") || words.includes("prune"))) {
        return "git worktree removal is reserved for devpipe cleanup";
      }
    }
    if (networkCommands.has(commandName)) return `${commandName} is not available to stages (no network access)`;
    if (commandName === "gh" || commandName === "glab") {
      const forgeReason = forgeCliDenialReason(words);
      if (forgeReason) return forgeReason;
    }
    if (commandName === "rm") {
      const removalReason = removalDenialReason(words, context);
      if (removalReason) return removalReason;
    }
    if (protectedConfigNamePattern.test(segment) && shellWriteOperatorPattern.test(segment)) {
      return "stage configuration (.claude/settings*, .devpipe.json) is read-only for stages";
    }
  }
  return undefined;
}

export function guardrailDenialReason(
  toolName: string,
  toolInput: Record<string, unknown>,
  context: GuardrailContext,
): string | undefined {
  if (toolName === "Bash") {
    return typeof toolInput.command === "string" ? bashDenialReason(toolInput.command, context) : undefined;
  }
  if (!fileWritingTools.has(toolName)) return undefined;
  const targetPath = toolInput.file_path ?? toolInput.notebook_path;
  if (typeof targetPath !== "string") return undefined;
  return fileWriteDenialReason(targetPath, context);
}

export function createGuardrailHook(context: GuardrailContext): HookCallback {
  return async (hookInput) => {
    const { tool_name: toolName, tool_input: toolInput } = hookInput as {
      tool_name?: string;
      tool_input?: Record<string, unknown>;
    };
    const denialReason = guardrailDenialReason(toolName ?? "", toolInput ?? {}, context);
    if (!denialReason) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `devpipe guardrail: ${denialReason}`,
      },
    };
  };
}
