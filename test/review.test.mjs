import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMergeRequestNumber } from "../dist/review.js";

test("parses MR numbers from all three forge URL shapes", () => {
  assert.equal(parseMergeRequestNumber("https://github.com/owner/repo/pull/6"), "6");
  assert.equal(parseMergeRequestNumber("https://gitlab.com/owner/repo/-/merge_requests/12"), "12");
  assert.equal(parseMergeRequestNumber("https://bitbucket.org/owner/repo/pull-requests/3"), "3");
});

test("parses bare and hash-prefixed numbers", () => {
  assert.equal(parseMergeRequestNumber("7"), "7");
  assert.equal(parseMergeRequestNumber("#7"), "7");
  assert.equal(parseMergeRequestNumber("  #7  "), "7");
});

test("rejects references with no number", () => {
  assert.throws(() => parseMergeRequestNumber("main"), /cannot parse/);
  assert.throws(() => parseMergeRequestNumber(""), /cannot parse/);
});
