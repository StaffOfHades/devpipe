import { evalKinds, type EvalKind } from "./evals.js";
import { complexityTiers, isComplexityTier, type ComplexityTier } from "./router.js";

export class CommandLineUsageError extends Error {}

export const devpipeUsageText =
  'usage: devpipe "<task description>" [--issue <ref>] [--stages plan,research,...]\n' +
  "               [--spec NNNN-slug] [--from <node>] [--no-interactive] [--no-worktree]\n" +
  "               [--publish-ticket | --no-publish-ticket] [--implement-model <model>]\n" +
  "               [--retry-context <spec-file>] [--route-tier <tier>]\n" +
  "       devpipe --spec NNNN-slug --from <node>    resume; the task is read from the run's task.md\n" +
  "       devpipe review <MR-ref> [--post [--formal]]\n" +
  "       devpipe tickets <doc-path> [--post]\n" +
  "       devpipe ticket-note <ticket-ref> --spec <NNNN-slug>\n" +
  "       devpipe cleanup [NNNN-slug ...] [--dry-run] [--force]\n" +
  '       devpipe observe "<text>" [--spec NNNN-slug]    log friction in devpipe itself (-- before text starting with -)\n' +
  "       devpipe observe --list | --filed <id> <issue-ref>\n" +
  "       devpipe eval [--only <name>] [--kind router|stage|summary]\n" +
  "       devpipe --help";

export function isHelpRequested(commandLineArguments: string[]): boolean {
  return commandLineArguments.some((argument) => argument === "--help" || argument === "-h");
}

export function takeFlagValue(commandLineArguments: string[], flagName: string): string | undefined {
  const flagIndex = commandLineArguments.indexOf(flagName);
  if (flagIndex === -1) return undefined;
  const flagValue = commandLineArguments[flagIndex + 1];
  // A missing value, or a following flag swallowed as the value, would silently change the run.
  if (flagValue === undefined || flagValue.startsWith("-")) {
    throw new CommandLineUsageError(`${flagName} requires a value`);
  }
  commandLineArguments.splice(flagIndex, 2);
  return flagValue;
}

function namesJoinedWithOr(names: readonly string[]): string {
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

export function takeEvalKindFlag(commandLineArguments: string[]): EvalKind | undefined {
  const evalKind = takeFlagValue(commandLineArguments, "--kind");
  if (evalKind === undefined) return undefined;
  const namedEvalKind = evalKinds.find((candidate) => candidate === evalKind);
  if (namedEvalKind !== undefined) return namedEvalKind;
  throw new CommandLineUsageError(`--kind must be ${namesJoinedWithOr(evalKinds)}, got ${evalKind}`);
}

// The answer to a held second rating (specs/0032): validated here so a typo never starts a run.
export function takeRouteTierFlag(commandLineArguments: string[]): ComplexityTier | undefined {
  const routeTier = takeFlagValue(commandLineArguments, "--route-tier");
  if (routeTier === undefined || isComplexityTier(routeTier)) return routeTier;
  throw new CommandLineUsageError(`--route-tier must be ${namesJoinedWithOr(complexityTiers)}, got ${routeTier}`);
}

// A flag followed by exactly two values (`--filed <id> <issue-ref>`); takeFlagValue takes one.
export function takeFlagValuePair(commandLineArguments: string[], flagName: string): [string, string] | undefined {
  const flagIndex = commandLineArguments.indexOf(flagName);
  if (flagIndex === -1) return undefined;
  const flagValues = commandLineArguments.slice(flagIndex + 1, flagIndex + 3);
  if (flagValues.length < 2 || flagValues.some((flagValue) => flagValue.startsWith("-"))) {
    throw new CommandLineUsageError(`${flagName} requires two values`);
  }
  commandLineArguments.splice(flagIndex, 3);
  return [flagValues[0], flagValues[1]];
}

export function takeBooleanFlag(commandLineArguments: string[], flagName: string): boolean {
  const flagIndex = commandLineArguments.indexOf(flagName);
  if (flagIndex === -1) return false;
  commandLineArguments.splice(flagIndex, 1);
  return true;
}

// Called after every known flag has been taken: anything flag-shaped left over is a typo or an
// unsupported option, and joining it into the task description would start a paid run on it.
export function rejectUnrecognizedFlags(remainingArguments: string[]): void {
  const unrecognizedFlags = remainingArguments.filter((argument) => argument.startsWith("-"));
  if (unrecognizedFlags.length > 0) {
    throw new CommandLineUsageError(`unrecognized flag(s): ${unrecognizedFlags.join(", ")}`);
  }
}
