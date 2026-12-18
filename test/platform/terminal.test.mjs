import { test } from "node:test";
import assert from "node:assert/strict";
import {
  colorEnabled,
  createPainter,
  describeToolUse,
  formatDuration,
  renderProgressBar,
  truncate,
} from "../../dist/platform/terminal.js";

test("progress bar fills finished nodes, shades the running one", () => {
  assert.equal(renderProgressBar(3, 7), "███▓░░░");
  assert.equal(renderProgressBar(0, 3), "▓░░");
});

test("duration formats seconds, minutes, hours", () => {
  assert.equal(formatDuration(45_000), "45s");
  assert.equal(formatDuration(134_000), "2m14s");
  assert.equal(formatDuration(3_720_000), "1h02m");
});

test("truncate keeps short text and ellipsizes long text to the limit", () => {
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncate("abcdefghij", 5), "abcd…");
});

test("painter wraps only when enabled", () => {
  assert.equal(createPainter(false)("x", "red"), "x");
  assert.equal(createPainter(true)("x", "red", "bold"), "\x1b[31m\x1b[1mx\x1b[0m");
});

test("NO_COLOR wins, FORCE_COLOR overrides a non-TTY, TTY otherwise", () => {
  assert.equal(colorEnabled({ NO_COLOR: "1", FORCE_COLOR: "1" }, { isTTY: true }), false);
  assert.equal(colorEnabled({ FORCE_COLOR: "1" }, { isTTY: false }), true);
  assert.equal(colorEnabled({ FORCE_COLOR: "0" }, { isTTY: true }), false);
  assert.equal(colorEnabled({}, { isTTY: true }), true);
  assert.equal(colorEnabled({ TERM: "dumb" }, { isTTY: true }), false);
  assert.equal(colorEnabled({}, { isTTY: false }), false);
});

test("tool use descriptions show the relevant target", () => {
  assert.equal(describeToolUse("Read", { file_path: "/repo/src/a.ts" }, "/repo"), "Read src/a.ts");
  assert.equal(describeToolUse("Bash", { command: "npm test\necho done" }, "/repo"), "Bash npm test");
  assert.equal(describeToolUse("Grep", { pattern: "foo" }, "/repo"), "Grep foo");
  assert.equal(describeToolUse("WebFetch", { url: "https://x.dev" }, "/repo"), "WebFetch https://x.dev");
  assert.equal(describeToolUse("mcp__x__y", {}, "/repo"), "mcp__x__y");
});
