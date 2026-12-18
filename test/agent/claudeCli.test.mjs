import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeExecutableOptions, UsageLimitWatcher } from "../../dist/agent/claudeCli.js";

const rejectedRateLimitEvent = {
  type: "rate_limit_event",
  rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1_800_000_000 },
};

test("assistant rate_limit error trips the watcher and carries the latest limit info", () => {
  const usageLimitWatcher = new UsageLimitWatcher();
  usageLimitWatcher.observe(rejectedRateLimitEvent);
  usageLimitWatcher.observe({ type: "assistant", error: "rate_limit", message: { content: [] } });
  assert.equal(usageLimitWatcher.limitReached, true);
  const usageLimitError = usageLimitWatcher.limitError("implement", "claude-opus-5-5", 0.42);
  assert.match(usageLimitError.message, /usage limit reached during implement \(five_hour limit\) — resets /);
  assert.equal(usageLimitError.partialCostUsd, 0.42);
});

test("rejected rate_limit_event alone does not trip — the session may continue on overage", () => {
  const usageLimitWatcher = new UsageLimitWatcher();
  usageLimitWatcher.observe(rejectedRateLimitEvent);
  usageLimitWatcher.observe({ type: "result", is_error: false });
  assert.equal(usageLimitWatcher.limitReached, false);
});

test("errored result while the plan status is rejected trips the watcher", () => {
  const usageLimitWatcher = new UsageLimitWatcher();
  usageLimitWatcher.observe(rejectedRateLimitEvent);
  usageLimitWatcher.observe({ type: "result", is_error: true });
  assert.equal(usageLimitWatcher.limitReached, true);
});

test("errored result without a rejected plan status is not a usage limit", () => {
  const usageLimitWatcher = new UsageLimitWatcher();
  usageLimitWatcher.observe({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning" } });
  usageLimitWatcher.observe({ type: "result", is_error: true });
  assert.equal(usageLimitWatcher.limitReached, false);
});

test("DEVPIPE_CLAUDE_BINARY sets the executable path; unset keeps the bundled CLI", () => {
  const previousBinaryPath = process.env.DEVPIPE_CLAUDE_BINARY;
  try {
    delete process.env.DEVPIPE_CLAUDE_BINARY;
    assert.deepEqual(claudeExecutableOptions(), {});
    process.env.DEVPIPE_CLAUDE_BINARY = "/usr/local/bin/claude";
    assert.deepEqual(claudeExecutableOptions(), { pathToClaudeCodeExecutable: "/usr/local/bin/claude" });
  } finally {
    if (previousBinaryPath === undefined) delete process.env.DEVPIPE_CLAUDE_BINARY;
    else process.env.DEVPIPE_CLAUDE_BINARY = previousBinaryPath;
  }
});
