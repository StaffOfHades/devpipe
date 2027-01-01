import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  childFailureOutput,
  isOneOf,
  isRecord,
  isStringArray,
  keysOf,
  parseJsonRecord,
  stringField,
} from "../../dist/platform/narrowing.js";

test("isRecord accepts plain objects only: arrays, null and primitives are refused", () => {
  assert.equal(isRecord({ key: 1 }), true);
  for (const refused of [[], null, undefined, "text", 7]) assert.equal(isRecord(refused), false);
});

test("isOneOf matches by identity against the listed members, whatever the candidate's type", () => {
  const tiers = ["trivial", "standard"];
  assert.equal(isOneOf(tiers, "standard"), true);
  assert.equal(isOneOf(tiers, "deep"), false);
  assert.equal(isOneOf([1, 2, 3], "2"), false);
  assert.equal(isOneOf(tiers, undefined), false);
});

test("stringField reads a string and treats every other value as absent", () => {
  assert.equal(stringField({ file_path: "a.ts" }, "file_path"), "a.ts");
  assert.equal(stringField({ file_path: 7 }, "file_path"), undefined);
  assert.equal(stringField({}, "file_path"), undefined);
});

test("isStringArray refuses a mixed array and a non-array", () => {
  assert.equal(isStringArray(["a", "b"]), true);
  assert.equal(isStringArray(["a", 1]), false);
  assert.equal(isStringArray("a"), false);
});

test("keysOf lists a table's own keys in declaration order", () => {
  assert.deepEqual(keysOf({ SIGINT: 2, SIGTERM: 15 }), ["SIGINT", "SIGTERM"]);
});

test("childFailureOutput reads a failed child's streams and reads any other thrown value as empty", () => {
  let childError;
  try {
    execFileSync(process.execPath, ["-e", 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'], { stdio: "pipe" });
  } catch (thrown) {
    childError = thrown;
  }
  assert.deepEqual(childFailureOutput(childError), { standardOutput: "out", standardError: "err" });
  assert.deepEqual(childFailureOutput("not an error object"), { standardOutput: "", standardError: "" });
  assert.deepEqual(childFailureOutput(new Error("plain")), { standardOutput: "", standardError: "" });
});

test("parseJsonRecord returns a top-level object and throws on a syntax error or any other top-level value", () => {
  assert.deepEqual(parseJsonRecord('{"forge": "github"}'), { forge: "github" });
  for (const refusedText of ["{ not json", "null", "[]", "7", '"text"']) assert.throws(() => parseJsonRecord(refusedText));
});
