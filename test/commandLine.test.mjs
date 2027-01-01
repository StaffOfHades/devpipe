import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CommandLineUsageError,
  isHelpRequested,
  rejectUnrecognizedFlags,
  takeBooleanFlag,
  takeChoiceFlag,
  takeFlagValue,
} from "../dist/commandLine.js";
import { evalKinds } from "../dist/commands/evals.js";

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

test("takeChoiceFlag takes a listed value and removes it; anything else is a usage error naming the choices", () => {
  const evalArguments = ["--kind", "router", "--only", "x"];
  assert.equal(takeChoiceFlag(evalArguments, "--kind", evalKinds), "router");
  assert.deepEqual(evalArguments, ["--only", "x"]);
  assert.equal(takeChoiceFlag(["--kind", "stage"], "--kind", evalKinds), "stage");
  assert.equal(takeChoiceFlag([], "--kind", evalKinds), undefined);
  assert.throws(() => takeChoiceFlag(["--kind", "routers"], "--kind", evalKinds), CommandLineUsageError);
  assert.throws(
    () => takeChoiceFlag(["--kind", "routers"], "--kind", evalKinds),
    /--kind must be stage, router, summary or tickets, got routers/,
  );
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
