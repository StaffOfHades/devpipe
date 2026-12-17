import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CommandLineUsageError,
  isHelpRequested,
  rejectUnrecognizedFlags,
  takeBooleanFlag,
  takeEvalKindFlag,
  takeFlagValue,
} from "../dist/commandLine.js";

test("--help and -h are recognized anywhere, a task mentioning help is not", () => {
  assert.equal(isHelpRequested(["--help"]), true);
  assert.equal(isHelpRequested(["review", "12", "-h"]), true);
  assert.equal(isHelpRequested(["add a --help flag to the CLI"]), false);
});

test("takeFlagValue removes the flag and its value", () => {
  const commandLineArguments = ["do the thing", "--spec", "0001-slug", "--no-worktree"];
  assert.equal(takeFlagValue(commandLineArguments, "--spec"), "0001-slug");
  assert.deepEqual(commandLineArguments, ["do the thing", "--no-worktree"]);
  assert.equal(takeFlagValue(commandLineArguments, "--from"), undefined);
});

test("takeFlagValue rejects a missing value and a swallowed following flag", () => {
  assert.throws(() => takeFlagValue(["task", "--spec"], "--spec"), CommandLineUsageError);
  assert.throws(() => takeFlagValue(["--stages", "--no-worktree"], "--stages"), /--stages requires a value/);
});

test("takeEvalKindFlag accepts router, stage and summary, rejects anything else", () => {
  const evalArguments = ["--kind", "router", "--only", "x"];
  assert.equal(takeEvalKindFlag(evalArguments), "router");
  assert.deepEqual(evalArguments, ["--only", "x"]);
  assert.equal(takeEvalKindFlag(["--kind", "stage"]), "stage");
  assert.equal(takeEvalKindFlag([]), undefined);
  assert.throws(() => takeEvalKindFlag(["--kind", "routers"]), /--kind must be stage, router or summary, got routers/);
});

test("takeBooleanFlag removes only the named flag", () => {
  const commandLineArguments = ["--post", "12"];
  assert.equal(takeBooleanFlag(commandLineArguments, "--post"), true);
  assert.deepEqual(commandLineArguments, ["12"]);
  assert.equal(takeBooleanFlag(commandLineArguments, "--formal"), false);
});

test("leftover flag-shaped arguments are rejected instead of becoming the task", () => {
  assert.throws(() => rejectUnrecognizedFlags(["--verbose", "task", "-x"]), /unrecognized flag\(s\): --verbose, -x/);
  assert.doesNotThrow(() => rejectUnrecognizedFlags(["Implement Phase 0 --stages is mentioned inline"]));
  assert.doesNotThrow(() => rejectUnrecognizedFlags([]));
});
