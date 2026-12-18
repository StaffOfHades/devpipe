import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tddValidationFailures } from "../tdd/tddRecord.js";
import type { SuiteResult } from "../tdd/tddRedCheck.js";
import { gitRawOutput } from "../platform/git.js";
import { paint } from "../platform/terminal.js";
import { interruptSignalOfChildError, RunInterruptedError } from "../platform/runInterruption.js";
import { devpipeConfigFileName } from "../platform/worktree.js";

// execSync's default 1 MB output buffer throws ENOBUFS on a passing but chatty suite, which
// read as a validation failure no implement retry could ever fix.
const validationOutputBufferBytes = 256 * 1024 * 1024;
const defaultValidationTimeoutSeconds = 30 * 60;

interface ValidationConfig {
  validationCommands: string[];
  timeoutSeconds: number;
}

// An unreadable config is an error, never an empty command list: skipping the gate would
// pass a change nothing checked.
type ParsedDevpipeConfig = { validationCommands?: unknown; validationTimeoutSeconds?: unknown };

// The gate's commands come from the commit the run started from when it has a readable
// .devpipe.json: the stage under test can rewrite the worktree's copy through Bash, and a
// gate must not be defined by what it gates. A repository without one at the base (or
// with a broken one) has nothing to protect, so the worktree's copy is used.
function baseCommitDevpipeConfig(workingDirectory: string, baseCommitSha: string | undefined): ParsedDevpipeConfig | undefined {
  if (baseCommitSha === undefined) return undefined;
  try {
    const baseConfigText = gitRawOutput(workingDirectory, ["show", `${baseCommitSha}:./.devpipe.json`]);
    const baseConfig = JSON.parse(baseConfigText);
    const configPath = join(workingDirectory, devpipeConfigFileName);
    if (!existsSync(configPath) || readFileSync(configPath, "utf8") !== baseConfigText) {
      console.log(
        `validate: .devpipe.json changed during this run — using the validation commands of the base commit ${baseCommitSha.slice(0, 8)}`,
      );
    }
    return baseConfig;
  } catch {
    return undefined;
  }
}

export function readValidationConfig(workingDirectory: string, baseCommitSha?: string): ValidationConfig {
  const configPath = join(workingDirectory, devpipeConfigFileName);
  let parsedConfig = baseCommitDevpipeConfig(workingDirectory, baseCommitSha);
  if (parsedConfig === undefined) {
    if (!existsSync(configPath)) return { validationCommands: [], timeoutSeconds: defaultValidationTimeoutSeconds };
    try {
      parsedConfig = JSON.parse(readFileSync(configPath, "utf8")) as ParsedDevpipeConfig;
    } catch {
      throw new Error(`validate: ${configPath} is not valid JSON — fix it, then resume --from validate`);
    }
  }
  const configuredTimeoutSeconds = parsedConfig.validationTimeoutSeconds;
  return {
    validationCommands: Array.isArray(parsedConfig.validationCommands) ? parsedConfig.validationCommands : [],
    timeoutSeconds:
      typeof configuredTimeoutSeconds === "number" && configuredTimeoutSeconds > 0
        ? configuredTimeoutSeconds
        : defaultValidationTimeoutSeconds,
  };
}

interface ValidationOutcome {
  passed: boolean;
  failureReport: string;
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
  for (const validationCommand of validationCommands) {
    try {
      execSync(validationCommand, {
        cwd: workingDirectory,
        stdio: "pipe",
        maxBuffer: validationOutputBufferBytes,
        timeout: timeoutSeconds * 1000,
        env: commandEnvironment,
      });
      console.log(
        expectedResult === "pass"
          ? `${paint("✓", "green", "bold")} ${paint(`${runLabel} pass — ${validationCommand}`, "green")}`
          : paint(`· ${runLabel} pass — ${validationCommand}`, "dim"),
      );
    } catch (validationError) {
      const interruptSignal = interruptSignalOfChildError(validationError);
      if (interruptSignal !== undefined) throw new RunInterruptedError(interruptSignal, runLabel);
      const executionError = validationError as { stdout?: Buffer; stderr?: Buffer; code?: string };
      const combinedOutput = `${executionError.stdout ?? ""}\n${executionError.stderr ?? ""}`;
      const outputTail = combinedOutput.split("\n").slice(-50).join("\n");
      const timeoutNote =
        executionError.code === "ETIMEDOUT"
          ? `\ntimed out after ${timeoutSeconds}s (validationTimeoutSeconds in .devpipe.json)`
          : "";
      failureReports.push(`FAILED: ${validationCommand}${timeoutNote}\n${outputTail}`);
      console.log(
        expectedResult === "pass"
          ? `${paint("✗", "red", "bold")} ${paint(`${runLabel} FAIL — ${validationCommand}`, "red")}`
          : `${paint("✓", "green", "bold")} ${paint(`${runLabel} fails as expected — ${validationCommand}`, "green")}`,
      );
    }
  }
  return { passed: failureReports.length === 0, failureReport: failureReports.join("\n\n") };
}

// AC2b rides validate: a tdd marker or placeholder left behind fails it like a failing test,
// so the report reaches validation.md and the implement retry loop unchanged.
export function runValidationNode(workingDirectory: string, baseCommitSha?: string): ValidationOutcome {
  const validationConfig = readValidationConfig(workingDirectory, baseCommitSha);
  const tddFailures = tddValidationFailures(workingDirectory, baseCommitSha);
  for (const tddFailure of tddFailures) console.log(`${paint("✗", "red", "bold")} ${paint(`validate ${tddFailure}`, "red")}`);
  if (validationConfig.validationCommands.length === 0) {
    console.log("validate: no validationCommands in .devpipe.json — skipping");
    return { passed: tddFailures.length === 0, failureReport: tddFailures.join("\n") };
  }
  const commandOutcome = runValidationCommands(workingDirectory, validationConfig);
  return {
    passed: commandOutcome.passed && tddFailures.length === 0,
    failureReport: [tddFailures.join("\n"), commandOutcome.failureReport].filter((report) => report !== "").join("\n\n"),
  };
}
