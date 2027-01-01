import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { isRecord, stringField, type UnknownRecord } from "../platform/narrowing.js";
import { devpipeConfigFileName } from "../platform/worktree.js";
import { implementationNotesFileName, observationsFileName, tddPlanFileName } from "../specification/specFileNames.js";
import { canonicalPath, summaryFileRelativePath } from "../specification/specRepository.js";
import { isTddWritablePath, tddStubToken } from "../tdd/tddPaths.js";
import type { StageName } from "./stages.js";

// What a stage may write with Write/Edit. Bash writes are bounded only by the
// command deny list below — the shell cannot be path-scoped reliably.
export type WriteScope = "spec-folder" | "spec-folder-and-summary" | "spec-folder-and-tests" | "repository";

export interface GuardrailContext {
  stageName: StageName;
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
  if (isSamePath(absoluteFilePath, join(workingDirectory, devpipeConfigFileName))) {
    return ".devpipe.json (validation commands, tracker config) is read-only for stages";
  }
  const gitEntry = join(workingDirectory, ".git");
  if (isSamePath(absoluteFilePath, gitEntry) || isWithin(absoluteFilePath, gitEntry)) {
    return ".git is read-only for stages";
  }
  return undefined;
}

// The exact path, never a basename match: the scopes that own no spec documents gain this one
// file at the spec folder's top and nothing nested or elsewhere (specs/0028).
function isObservationsFile(absoluteFilePath: string, specDirectory: string): boolean {
  return isSamePath(absoluteFilePath, join(specDirectory, observationsFileName));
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
    case "spec-folder-and-tests": {
      if (insideSpecFolder) {
        return basename(absoluteFilePath) === tddPlanFileName || isObservationsFile(absoluteFilePath, context.specDirectory)
          ? undefined
          : `the ${context.stageName} stage may write only ${tddPlanFileName} and ${observationsFileName} inside ${context.specDirectory}`;
      }
      if (!isWithin(absoluteFilePath, context.workingDirectory)) {
        return `the ${context.stageName} stage writes only inside ${context.workingDirectory}`;
      }
      const relativePath = relative(canonicalizeForComparison(context.workingDirectory), canonicalizeForComparison(absoluteFilePath));
      if (isTddWritablePath(relativePath)) return undefined;
      return (
        `the ${context.stageName} stage writes only tests, mocks and placeholders: ${relativePath} has no "test" or ` +
        `${tddStubToken} in a folder or file name, sits under no spec folder, and ends in neither _spec.rb nor .spec.<js|ts>`
      );
    }
    case "repository": {
      if (insideSpecFolder) {
        return basename(absoluteFilePath) === implementationNotesFileName || isObservationsFile(absoluteFilePath, context.specDirectory)
          ? undefined
          : `the ${context.stageName} stage may write only ${implementationNotesFileName} and ${observationsFileName} inside ${context.specDirectory}`;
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
  return `${cliName} ${resource ?? ""} ${verb ?? ""} writes to the forge; only read verbs are available to stages`
    .replace(/\s+/g, " ")
    .trim();
}

const repositoryChangingGitSubcommands = new Set([
  "add",
  "commit",
  "reset",
  "checkout",
  "restore",
  "switch",
  "stash",
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "apply",
  "am",
  "mv",
  "rm",
  "clean",
]);
const everyArgumentIsWrittenCommands = new Set(["tee", "touch", "chmod", "truncate"]);
const lastArgumentIsWrittenCommands = new Set(["cp", "mv", "ln"]);

function isRepositoryFileOutsideSpecFolder(pathArgument: string, context: GuardrailContext): boolean {
  if (pathArgument === "" || pathArgument.includes("$")) return false;
  const absoluteTarget = absoluteFromWorkingDirectory(pathArgument, context.workingDirectory);
  return isWithin(absoluteTarget, context.workingDirectory) && !isWithin(absoluteTarget, context.specDirectory);
}

// Write/Edit scope alone left the shell open: a reviewer could not Edit code but could
// `sed -i` it, redirect over it, or commit. A stage that does not own the repository gets
// the habitual shell shapes of a repository write refused; scratch files belong outside
// the worktree. Still shallow — `node -e` writes whatever it likes.
function repositoryWriteByNonOwningStage(words: string[], context: GuardrailContext): string | undefined {
  const [commandName, ...commandArguments] = words;
  const pathArguments = commandArguments.filter((word) => !word.startsWith("-"));
  if (commandName === "git") {
    // `-C <dir>` and `-c <key=value>` take a value; the subcommand is the first word after them.
    const gitSubcommand = commandArguments.find(
      (word, wordIndex) => !word.startsWith("-") && !/^-[Cc]$/.test(commandArguments[wordIndex - 1] ?? ""),
    );
    return gitSubcommand !== undefined && repositoryChangingGitSubcommands.has(gitSubcommand) ? `git ${gitSubcommand}` : undefined;
  }
  let writtenPaths: string[] = [];
  if (everyArgumentIsWrittenCommands.has(commandName)) writtenPaths = pathArguments;
  if (lastArgumentIsWrittenCommands.has(commandName)) writtenPaths = pathArguments.slice(-1);
  // The sed script is an argument too; only arguments naming an existing file are targets.
  if (commandName === "sed" && commandArguments.some((word) => /^-[a-zA-Z]*i|^--in-place/.test(word))) {
    writtenPaths = pathArguments.filter((word) => existsSync(absoluteFromWorkingDirectory(word, context.workingDirectory)));
  }
  const repositoryPath = writtenPaths.find((pathArgument) => isRepositoryFileOutsideSpecFolder(pathArgument, context));
  return repositoryPath === undefined ? undefined : `${commandName} ${repositoryPath}`;
}

// Redirections are read from the whole command with quoted text removed, and only when the
// operator stands alone: `=>` and `->` inside a search pattern are not writes.
function redirectionIntoRepository(command: string, context: GuardrailContext): string | undefined {
  const unquotedCommand = command.replace(/'[^']*'|"[^"]*"/g, " ");
  for (const redirection of unquotedCommand.matchAll(/(?:^|\s)\d?>>?\s*([^\s<>&|;]+)/g)) {
    if (isRepositoryFileOutsideSpecFolder(redirection[1], context)) return `> ${redirection[1]}`;
  }
  return undefined;
}

export function bashDenialReason(command: string, context: GuardrailContext): string | undefined {
  if (context.writeScope !== "repository") {
    const repositoryWrite =
      redirectionIntoRepository(command, context) ??
      commandSegments(command)
        .map((segment) => segmentWords(segment))
        .filter((words) => words.length > 0)
        .map((words) => repositoryWriteByNonOwningStage(words, context))
        .find((write) => write !== undefined);
    if (repositoryWrite) {
      return (
        `the ${context.stageName} stage never changes the repository (${repositoryWrite}); ` +
        `write inside ${context.specDirectory} or outside the worktree`
      );
    }
  }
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

export function guardrailDenialReason(toolName: string, toolInput: UnknownRecord, context: GuardrailContext): string | undefined {
  if (toolName === "Bash") {
    const command = stringField(toolInput, "command");
    return command === undefined ? undefined : bashDenialReason(command, context);
  }
  if (!fileWritingTools.has(toolName)) return undefined;
  const targetPath = stringField(toolInput, "file_path") ?? stringField(toolInput, "notebook_path");
  return targetPath === undefined ? undefined : fileWriteDenialReason(targetPath, context);
}

// A tool hook's input as far as devpipe reads it: the SDK types tool_input as unknown, and a
// hook event without a tool reads as no tool with no input.
export function toolUseOfHookInput(hookInput: unknown): { toolName: string; toolInput: UnknownRecord } {
  const input = isRecord(hookInput) ? hookInput : {};
  return { toolName: stringField(input, "tool_name") ?? "", toolInput: isRecord(input.tool_input) ? input.tool_input : {} };
}

export function createGuardrailHook(context: GuardrailContext): HookCallback {
  return async (hookInput) => {
    const { toolName, toolInput } = toolUseOfHookInput(hookInput);
    const denialReason = guardrailDenialReason(toolName, toolInput, context);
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
