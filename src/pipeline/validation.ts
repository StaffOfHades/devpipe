import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gitRawOutput } from "../platform/git.js";
import { isStringArray, parseJsonRecord, type UnknownRecord } from "../platform/narrowing.js";
import { interruptSignalOfChildError, RunInterruptedError } from "../platform/runInterruption.js";
import { paint } from "../platform/terminal.js";
import { devpipeConfigFileName } from "../platform/worktree.js";
import { tddValidationFailures } from "../tdd/tddRecord.js";
import type { SuiteResult } from "../tdd/tddRedCheck.js";
import { defaultMaximumLoopBacksPerRun } from "./nodes.js";

// The default 1 MB output buffer ends a passing but chatty suite with ENOBUFS, which
// read as a validation failure no implement retry could ever fix.
const validationOutputBufferBytes = 256 * 1024 * 1024;
const defaultValidationTimeoutSeconds = 30 * 60;

interface ValidationConfig {
  validationCommands: string[];
  timeoutSeconds: number;
}

// An unreadable config is an error, never an empty command list: skipping the gate would
// pass a change nothing checked.
// The gate's commands come from the commit the run started from when it has a readable
// .devpipe.json: the stage under test can rewrite the worktree's copy through Bash, and a
// gate must not be defined by what it gates. A repository without one at the base (or
// with a broken one) has nothing to protect, so the worktree's copy is used.
function baseCommitDevpipeConfig(
  workingDirectory: string,
  baseCommitSha: string | undefined,
  announceChangedConfig = true,
): UnknownRecord | undefined {
  if (baseCommitSha === undefined) return undefined;
  try {
    const baseConfigText = gitRawOutput(workingDirectory, ["show", `${baseCommitSha}:./.devpipe.json`]);
    const baseConfig = parseJsonRecord(baseConfigText);
    const configPath = join(workingDirectory, devpipeConfigFileName);
    if (announceChangedConfig && (!existsSync(configPath) || readFileSync(configPath, "utf8") !== baseConfigText)) {
      console.log(
        `validate: .devpipe.json changed during this run — using the validation commands of the base commit ${baseCommitSha.slice(0, 8)}`,
      );
    }
    return baseConfig;
  } catch {
    return undefined;
  }
}

export interface InvalidValidationCommands {
  invalidReason: string;
  fixAdvice: string;
}

// Worded by the copy that was read: editing the worktree's file changes nothing when the base
// commit's copy is the one in force.
function invalidCommandList(
  validationCommands: unknown,
  baseCommitShaRead: string | undefined,
  configPath: string,
): InvalidValidationCommands {
  const valueText = `${JSON.stringify(validationCommands)}, not a list of command strings`;
  return baseCommitShaRead === undefined
    ? { invalidReason: `validationCommands in ${configPath} is ${valueText}`, fixAdvice: "Fix it in that file." }
    : {
        invalidReason: `validationCommands in ${devpipeConfigFileName} at the run's base commit ${baseCommitShaRead.slice(0, 8)} is ${valueText}`,
        fixAdvice:
          "The run reads .devpipe.json from its base commit when that copy parses: fix validationCommands there " +
          "(commit it, then point base-commit.md at that commit or start a new run).",
      };
}

// A present list that is not command strings is never read as empty (a skipped gate) and never
// reaches the shell. Checked at run start, beside the run cap, so the halt comes before any
// stage is paid and resumes as the invocation was started. An unreadable worktree copy is the
// run cap reading's halt, not this one's.
export function invalidValidationCommands(workingDirectory: string, baseCommitSha?: string): InvalidValidationCommands | undefined {
  const configPath = join(workingDirectory, devpipeConfigFileName);
  let parsedConfig = baseCommitDevpipeConfig(workingDirectory, baseCommitSha, false);
  const usesBaseCommitCopy = parsedConfig !== undefined;
  if (parsedConfig === undefined) {
    if (!existsSync(configPath)) return undefined;
    try {
      parsedConfig = parseJsonRecord(readFileSync(configPath, "utf8"));
    } catch {
      return undefined;
    }
  }
  const { validationCommands = [] } = parsedConfig;
  return isStringArray(validationCommands)
    ? undefined
    : invalidCommandList(validationCommands, usesBaseCommitCopy ? baseCommitSha : undefined, configPath);
}

export function readValidationConfig(workingDirectory: string, baseCommitSha?: string): ValidationConfig {
  const configPath = join(workingDirectory, devpipeConfigFileName);
  let parsedConfig = baseCommitDevpipeConfig(workingDirectory, baseCommitSha);
  const usesBaseCommitCopy = parsedConfig !== undefined;
  if (parsedConfig === undefined) {
    if (!existsSync(configPath)) return { validationCommands: [], timeoutSeconds: defaultValidationTimeoutSeconds };
    try {
      parsedConfig = parseJsonRecord(readFileSync(configPath, "utf8"));
    } catch {
      throw new Error(`validate: ${configPath} is not valid JSON holding an object — fix it, then resume --from validate`);
    }
  }
  const { validationCommands = [], validationTimeoutSeconds: configuredTimeoutSeconds } = parsedConfig;
  // The run start halts on this shape (invalidValidationCommands) before any stage is paid, so
  // reaching it here means the config changed under the run. No resume node is named: tdd's
  // entry and implement's red check read through here too.
  if (!isStringArray(validationCommands)) {
    const { invalidReason, fixAdvice } = invalidCommandList(validationCommands, usesBaseCommitCopy ? baseCommitSha : undefined, configPath);
    throw new Error(`validate: ${invalidReason}. ${fixAdvice}`);
  }
  return {
    validationCommands,
    timeoutSeconds:
      typeof configuredTimeoutSeconds === "number" && configuredTimeoutSeconds > 0
        ? configuredTimeoutSeconds
        : defaultValidationTimeoutSeconds,
  };
}

export type LoopBackRunCapReading = { maximumLoopBacksPerRun: number } | { invalidRunCapReason: string };

// specs/0046 AC5: read like validationCommands, from the base commit's copy first, so a stage
// cannot raise its own cap. Unlike validationTimeoutSeconds a bad value is never defaulted: a
// cap that silently became 5 would be a skipped gate.
export function readLoopBackRunCap(workingDirectory: string, baseCommitSha?: string): LoopBackRunCapReading {
  const configPath = join(workingDirectory, devpipeConfigFileName);
  let parsedConfig = baseCommitDevpipeConfig(workingDirectory, baseCommitSha, false);
  if (parsedConfig === undefined) {
    if (!existsSync(configPath)) return { maximumLoopBacksPerRun: defaultMaximumLoopBacksPerRun };
    try {
      parsedConfig = parseJsonRecord(readFileSync(configPath, "utf8"));
    } catch {
      return { invalidRunCapReason: `${configPath} is not valid JSON holding an object, so maximumLoopBacksPerRun cannot be read` };
    }
  }
  const configuredRunCap = parsedConfig.maximumLoopBacksPerRun;
  if (configuredRunCap === undefined) return { maximumLoopBacksPerRun: defaultMaximumLoopBacksPerRun };
  if (typeof configuredRunCap === "number" && Number.isInteger(configuredRunCap) && configuredRunCap > 0) {
    return { maximumLoopBacksPerRun: configuredRunCap };
  }
  return { invalidRunCapReason: `maximumLoopBacksPerRun in .devpipe.json is ${JSON.stringify(configuredRunCap)}, not a positive integer` };
}

// A passing command's own word that something is below par, e.g. `coverage warning: …`
// from scripts/coverage.mjs: a lowercase tool name, then `warning: `, at the start of a
// line. Narrow on purpose — runtime notices (`(node:123) Warning:`), `npm warn` and linter
// rows do not match — and print-only: a warning never fails the gate. Column 0 only:
// validate prints the lines it found indented, so a suite that runs validate inside its
// tests (devpipe's own) does not hand them back to the validate that runs the suite.
const ansiEscapePattern = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const validationWarningLinePattern = /^[a-z][a-z0-9-]* warning: \S/;

export interface ValidationOutcome {
  passed: boolean;
  failureReport: string;
  // Lines a passing command printed as warnings; with `passed` they make validate's three
  // outcomes: pass, warning, fail.
  warningLines: string[];
  // What a validate → implement line in edges.md names as its trigger.
  failingCheckNames: string[];
}

// "fail" is for a run meant to fail — the red check with markers removed — so the console
// shows a failing suite as the good outcome rather than an error.
export function runValidationCommands(
  workingDirectory: string,
  validationConfig: ValidationConfig,
  extraEnvironment: Record<string, string> = {},
  runLabel = "validate",
  expectedResult: SuiteResult = "pass",
): ValidationOutcome {
  const { validationCommands, timeoutSeconds } = validationConfig;
  // NODE_TEST_CONTEXT is node:test's own parent-to-child signal; inherited by a target's
  // `node --test` (devpipe run under a test runner) it forces TAP and drops every reporter.
  const commandEnvironment: NodeJS.ProcessEnv = { ...process.env, ...extraEnvironment };
  delete commandEnvironment.NODE_TEST_CONTEXT;
  const failureReports: string[] = [];
  const failingCheckNames: string[] = [];
  const warningLines: string[] = [];
  for (const validationCommand of validationCommands) {
    // spawnSync, not execSync: a passing command's stderr is read too, where a tool's
    // closing warning lines land.
    const commandRun = spawnSync(validationCommand, {
      cwd: workingDirectory,
      shell: true,
      stdio: "pipe",
      maxBuffer: validationOutputBufferBytes,
      timeout: timeoutSeconds * 1000,
      env: commandEnvironment,
    });
    const spawnErrorCode = commandRun.error !== undefined && "code" in commandRun.error ? commandRun.error.code : undefined;
    const combinedOutput = `${commandRun.stdout ?? ""}\n${commandRun.stderr ?? ""}`;
    if (commandRun.status === 0 && commandRun.error === undefined) {
      const commandWarningLines = combinedOutput
        .split("\n")
        .map((outputLine) => outputLine.replace(ansiEscapePattern, "").trimEnd())
        .filter((outputLine) => validationWarningLinePattern.test(outputLine));
      warningLines.push(...commandWarningLines);
      if (expectedResult !== "pass") {
        console.log(paint(`· ${runLabel} pass — ${validationCommand}`, "dim"));
      } else if (commandWarningLines.length === 0) {
        console.log(`${paint("✓", "green", "bold")} ${paint(`${runLabel} pass — ${validationCommand}`, "green")}`);
      } else {
        console.log(`${paint("!", "yellow", "bold")} ${paint(`${runLabel} warning — ${validationCommand}`, "yellow")}`);
        for (const warningLine of commandWarningLines) console.log(paint(`  ${warningLine}`, "yellow"));
      }
      continue;
    }
    const interruptSignal = interruptSignalOfChildError({ signal: commandRun.signal, code: spawnErrorCode });
    if (interruptSignal !== undefined) throw new RunInterruptedError(interruptSignal, runLabel);
    const outputTail = combinedOutput.split("\n").slice(-50).join("\n");
    const timeoutNote =
      spawnErrorCode === "ETIMEDOUT" ? `\ntimed out after ${timeoutSeconds}s (validationTimeoutSeconds in .devpipe.json)` : "";
    failureReports.push(`FAILED: ${validationCommand}${timeoutNote}\n${outputTail}`);
    failingCheckNames.push(validationCommand);
    console.log(
      expectedResult === "pass"
        ? `${paint("✗", "red", "bold")} ${paint(`${runLabel} FAIL — ${validationCommand}`, "red")}`
        : `${paint("✓", "green", "bold")} ${paint(`${runLabel} fails as expected — ${validationCommand}`, "green")}`,
    );
  }
  return { passed: failureReports.length === 0, failureReport: failureReports.join("\n\n"), failingCheckNames, warningLines };
}

// AC2b rides validate: a tdd marker or placeholder left behind fails it like a failing test,
// so the report reaches validation.md and the implement retry loop unchanged.
export function runValidationNode(workingDirectory: string, baseCommitSha?: string): ValidationOutcome {
  const validationConfig = readValidationConfig(workingDirectory, baseCommitSha);
  const tddFailures = tddValidationFailures(workingDirectory, baseCommitSha);
  for (const tddFailure of tddFailures) console.log(`${paint("✗", "red", "bold")} ${paint(`validate ${tddFailure}`, "red")}`);
  const tddCheckNames = tddFailures.length > 0 ? ["tdd leftovers"] : [];
  if (validationConfig.validationCommands.length === 0) {
    console.log("validate: no validationCommands in .devpipe.json — skipping");
    return { passed: tddFailures.length === 0, failureReport: tddFailures.join("\n"), failingCheckNames: tddCheckNames, warningLines: [] };
  }
  const commandOutcome = runValidationCommands(workingDirectory, validationConfig);
  return {
    passed: commandOutcome.passed && tddFailures.length === 0,
    failureReport: [tddFailures.join("\n"), commandOutcome.failureReport].filter((report) => report !== "").join("\n\n"),
    failingCheckNames: [...tddCheckNames, ...commandOutcome.failingCheckNames],
    warningLines: commandOutcome.warningLines,
  };
}

const isoTimestampPattern = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const clockTimePattern = /\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g;
// node:test puts the unit first (`duration_ms 12.3`, `duration_ms: 12.3`); runners put it after.
const unitFirstDurationPattern = /\bduration_ms:?[ \t]*\d+(?:\.\d+)?/g;
// One optional space or tab, never `\s`: a newline there would mask a line-final number whenever
// the next line opens with a standalone `s`, `m` or `ms` word.
const unitLastDurationPattern = /\b\d+(?:\.\d+)?[ \t]?(?:ms|s|m)\b/g;
// A coverage table's cells (`| 88.44 |`) and a decimal percentage (`88.44% branch coverage`):
// branch coverage of an unchanged tree differs between runs by a few hundredths. Decimals
// only — a whole number beside a column rule or a percent sign stays significant.
const coverageTableCellPattern = /\b\d+\.\d+(?=[ \t]*\|)/g;
const decimalPercentagePattern = /\b\d+\.\d+%/g;

// specs/0046 AC8: two failure reports are the same attempt when they match after masking only
// what changes on every run of an unchanged failure. Every other number stays significant (a
// failing count, a line number): a false stall halts correct work, a missed one only spends a
// retry the cap already bounds. No runner output is parsed; this is text over the whole report.
// Coverage figures are masked because a command that measures coverage (devpipe's own gate)
// puts table rows in the tail, and the unchanged-worktree condition still guards a false stall.
export function normalizedFailureReport(failureReport: string): string {
  return failureReport
    .replace(ansiEscapePattern, "")
    .replace(isoTimestampPattern, "<timestamp>")
    .replace(clockTimePattern, "<time>")
    .replace(unitFirstDurationPattern, "duration_ms <duration>")
    .replace(unitLastDurationPattern, "<duration>")
    .replace(coverageTableCellPattern, "<coverage>")
    .replace(decimalPercentagePattern, "<coverage>%")
    .split("\n")
    .map((reportLine) => reportLine.trimEnd())
    .join("\n");
}

// The report keeps only an output tail, which unchanged lines (coverage rows, totals) can fill
// while the failure above them moved, so a stall also needs a worktree implement left as it
// was. Implement's writes are checkpoint commits, so HEAD carries nearly every change; the
// status and the uncommitted diff catch what the hook did not commit. Both can pass 1 MB when
// the tests rewrite a fixture or leave many untracked files, so they get validation's buffer.
// No fingerprint (a git failure, or output past even that) never matches, so it is no stall:
// a missed stall only spends a retry the cap bounds, a crash here would end the run.
export function worktreeFingerprint(workingDirectory: string): string | undefined {
  const outputHash = (gitArguments: string[]) =>
    createHash("sha256")
      .update(gitRawOutput(workingDirectory, gitArguments, validationOutputBufferBytes))
      .digest("hex");
  try {
    return [
      gitRawOutput(workingDirectory, ["rev-parse", "HEAD"]).trim(),
      outputHash(["status", "--porcelain=v1", "--untracked-files=all"]),
      outputHash(["diff", "HEAD", "--binary"]),
    ].join("\n");
  } catch {
    return undefined;
  }
}
