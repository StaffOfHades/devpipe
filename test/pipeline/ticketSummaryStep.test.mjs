import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureConsoleLines, installFakeTrackerClis } from "../helpers/fakeTrackerCli.mjs";

// specs/0031: the summary step runs in runPipeline after startRun and before routing, fresh
// --issue runs only, when the threaded ticketContextRecord says so. `askTicketSummary` replaces
// the one query() call (test-only option, like `classifyTask` for the router), so no test spends tokens.
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));

// Any real model call reaches this binary: it records the attempt and fails. After the summary
// step the router is the next call, so one recorded call means "the run continued to routing".
const claudeScratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-claude-"));
const claudeCallMarkerPath = join(claudeScratchDirectory, "claude-calls");
const claudeArgumentLogPath = join(claudeScratchDirectory, "claude-arguments");
const fakeClaudeBinaryPath = join(claudeScratchDirectory, "claude");
writeFileSync(
  fakeClaudeBinaryPath,
  `#!/bin/sh\necho called >> "${claudeCallMarkerPath}"\nfor argument in "$@"; do echo "$argument" >> "${claudeArgumentLogPath}"; done\necho --- >> "${claudeArgumentLogPath}"\nexit 1\n`,
  { mode: 0o755 },
);
process.env.DEVPIPE_CLAUDE_BINARY = fakeClaudeBinaryPath;

const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const ticketSummaryModulePath = "../../dist/routing/ticketSummary.js";
const claudeCliModulePath = "../../dist/agent/claudeCli.js";
const runInterruptionModulePath = "../../dist/platform/runInterruption.js";
const specRepositoryModulePath = "../../dist/specification/specRepository.js";

const taskText = "Implement github ticket #27: Fetch ticket context. The full ticket text is in the spec directory's issue.md.";
const issueHeader = "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\n\n";
const issueMarkdownText = `${issueHeader}Body: decide the cap. See https://example.com/design.\n`;
const issueExtrasText = "# Linked and child tickets of #27\n\n## child #32 — Child task\n\nURL: https://github.com/owner/repo/issues/32\n\nBody of 32.\n";

const triggeredRecord = {
  summaryTriggered: true,
  omittedCommentCount: 3,
  omittedChildCount: 1,
  omittedLinkedCount: 2,
  omittedRemoteLinkCount: 4,
  truncatedTextCount: 1,
};
const untriggeredRecord = { ...triggeredRecord, summaryTriggered: false };

// An issue.md of exactly `characterCount` characters, so ratios are exact.
function issueMarkdownOfLength(characterCount) {
  return issueHeader + "b".repeat(characterCount - issueHeader.length - 1) + "\n";
}

const answer = (summaryText, extra = {}) => async () => ({ summaryText, costUsd: 0.0123, durationMs: 42, ...extra });

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout() {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-run-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

function claudeCallCount() {
  return existsSync(claudeCallMarkerPath) ? readFileSync(claudeCallMarkerPath, "utf8").split("\n").filter(Boolean).length : 0;
}

// Runs the pipeline with no worktree and no interaction; returns how it settled, every console
// line, the summary calls, the real model calls made, the spec folder and the one run-log line.
async function runIssuePipeline({
  checkoutDirectory = committedCheckout(),
  issueMarkdown = issueMarkdownText,
  issueExtrasMarkdown,
  ticketContextRecord = triggeredRecord,
  askTicketSummary = answer("## Goal\n\nDecide the cap.\n"),
  extraOptions = {},
} = {}) {
  const { runPipeline } = await import(pipelineModulePath);
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-summary-run-log-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  const claudeCallsBefore = claudeCallCount();
  const summaryCalls = [];
  const recordingAsk = async (summaryPrompt, workingDirectory) => {
    summaryCalls.push({ summaryPrompt, workingDirectory });
    return askTicketSummary(summaryPrompt, workingDirectory);
  };
  let settled;
  const { capturedLines } = await captureConsoleLines(async () => {
    try {
      settled = {
        result: await runPipeline(taskText, checkoutDirectory, {
          worktreeEnabled: false,
          interactiveEnabled: false,
          issueReference: "#27",
          issueMarkdown,
          issueExtrasMarkdown,
          ticketContextRecord,
          askTicketSummary: recordingAsk,
          ...extraOptions,
        }),
      };
    } catch (error) {
      settled = { error };
    }
  });
  const specsDirectory = join(checkoutDirectory, "specs");
  const specDirectoryName = readdirSync(specsDirectory).find((entry) => /^\d{4}-/.test(entry));
  const runLogLines = existsSync(runLogPath)
    ? readFileSync(runLogPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  assert.equal(runLogLines.length, 1, `one run-log line: ${JSON.stringify(runLogLines)}`);
  return {
    checkoutDirectory,
    settled,
    consoleLines: capturedLines.flatMap((line) => line.split("\n")),
    summaryCalls,
    claudeCalls: claudeCallCount() - claudeCallsBefore,
    specDirectoryName,
    specDirectory: join(specsDirectory, specDirectoryName),
    runLogLine: runLogLines[0],
  };
}

const summaryStatusLines = (consoleLines) => consoleLines.filter((line) => line.startsWith("issue-summary:"));

function assertContinuedToRoutingWithoutSummary(run, reasonPattern) {
  const statusLines = summaryStatusLines(run.consoleLines);
  assert.equal(statusLines.length, 1, `exactly one issue-summary line:\n${run.consoleLines.join("\n")}`);
  assert.match(statusLines[0], reasonPattern);
  assert.match(statusLines[0], /continuing with issue\.md alone$/);
  assert.ok(!existsSync(join(run.specDirectory, "issue-summary.md")), "no issue-summary.md after a failed summary");
  assert.equal(run.claudeCalls, 1, "the run went on to routing (the router is the one real model call)");
  assert.ok(run.settled.error, "the fake router fails the run after routing starts");
}

function summaryStageEntry(runLogLine) {
  const summaryEntries = runLogLine.stages.filter((stageEntry) => stageEntry.stageName === "issue-summary");
  assert.equal(summaryEntries.length, 1, `one issue-summary stage entry: ${JSON.stringify(runLogLine.stages)}`);
  return summaryEntries[0];
}

test("a triggered --issue run writes the summary text to issue-summary.md, committed by code, then routes (AC1, AC2)", async () => {
  const summaryText = "## Goal\n\nDecide the remote-link cap.\n\n## Open questions\n\n- Is 20 enough?\n";
  const run = await runIssuePipeline({ askTicketSummary: answer(summaryText) });
  assert.equal(run.summaryCalls.length, 1, "exactly one summary call");
  assert.equal(readFileSync(join(run.specDirectory, "issue-summary.md"), "utf8"), summaryText);
  assert.match(git(run.specDirectory, "log", "--format=%s"), /^devpipe: write issue-summary\.md$/m);
  assert.equal(git(run.specDirectory, "status", "--porcelain", "--", "issue-summary.md"), "", "committed, never read as a human edit");
  assert.equal(run.claudeCalls, 1, "routing follows the summary");
});

test("the summary call reads issue.md and issue-extras.md as written, and nothing is refetched (AC4b)", async () => {
  const fakeClis = installFakeTrackerClis({ github: { repository: "owner/repo", issues: {}, pullRequests: {} } });
  try {
    const run = await runIssuePipeline({ issueExtrasMarkdown: issueExtrasText });
    assert.equal(run.summaryCalls.length, 1);
    const [{ summaryPrompt }] = run.summaryCalls;
    assert.ok(summaryPrompt.includes(issueMarkdownText), "issue.md verbatim");
    assert.ok(summaryPrompt.includes(issueExtrasText), "issue-extras.md verbatim");
    assert.deepEqual(fakeClis.calls(), [], "no tracker read during the run");
  } finally {
    fakeClis.restore();
  }
});

test("an untriggered ticket makes no summary call and writes no issue-summary.md (AC1b)", async () => {
  const run = await runIssuePipeline({ ticketContextRecord: untriggeredRecord });
  assert.deepEqual(run.summaryCalls, []);
  assert.ok(!existsSync(join(run.specDirectory, "issue-summary.md")));
  assert.deepEqual(summaryStatusLines(run.consoleLines), []);
  assert.equal(run.claudeCalls, 1, "only the router was called");
  assert.equal(run.runLogLine.ticketContext.summaryOutcome, "not-triggered");
  assert.equal(run.runLogLine.ticketContext.summaryRatio, null);
});

test("a run without --issue has no summary step and logs ticketContext as null (AC1c)", async () => {
  const run = await runIssuePipeline({
    extraOptions: { issueReference: undefined, issueMarkdown: undefined, ticketContextRecord: undefined },
  });
  assert.deepEqual(run.summaryCalls, []);
  assert.deepEqual(summaryStatusLines(run.consoleLines), []);
  assert.strictEqual(run.runLogLine.ticketContext, null);
  assert.equal(run.runLogLine.stages.filter((stageEntry) => stageEntry.stageName === "issue-summary").length, 0);
});

test("a summary call that throws prints one line naming the error, writes nothing, logs the attempt and continues to routing (AC3, AC2b)", async () => {
  const { ticketSummaryModelIdentifier } = await import(ticketSummaryModulePath);
  const run = await runIssuePipeline({
    askTicketSummary: async () => {
      throw new Error("summary transport broke");
    },
  });
  assertContinuedToRoutingWithoutSummary(run, /summary transport broke/);
  const stageEntry = summaryStageEntry(run.runLogLine);
  assert.equal(stageEntry.modelIdentifier, ticketSummaryModelIdentifier);
  assert.equal(run.runLogLine.ticketContext.summaryOutcome, "failed");
});

test("a non-success result prints one line naming the subtype and logs its cost and subtype (AC3, AC2b)", async () => {
  const run = await runIssuePipeline({
    askTicketSummary: answer("partial text", { endedEarlySubtype: "error_max_turns", costUsd: 0.0077 }),
  });
  assertContinuedToRoutingWithoutSummary(run, /error_max_turns/);
  const stageEntry = summaryStageEntry(run.runLogLine);
  assert.equal(stageEntry.endedEarly, "error_max_turns");
  assert.equal(stageEntry.costUsd, 0.0077);
  assert.equal(run.runLogLine.totalCostUsd, 0.0077);
});

test("an empty or whitespace-only summary prints one line naming it empty and writes nothing (AC3)", async () => {
  for (const summaryText of ["", "  \n\t\n"]) {
    const run = await runIssuePipeline({ askTicketSummary: answer(summaryText) });
    assertContinuedToRoutingWithoutSummary(run, /empty/);
    summaryStageEntry(run.runLogLine);
  }
});

test("a usage limit during the summary call halts with a --from plan resume, before routing (AC3)", async () => {
  const { UsageLimitReachedError } = await import(claudeCliModulePath);
  const { ticketSummaryModelIdentifier } = await import(ticketSummaryModulePath);
  const run = await runIssuePipeline({
    askTicketSummary: async () => {
      throw new UsageLimitReachedError("issue-summary", ticketSummaryModelIdentifier, undefined, 0.0042);
    },
  });
  assert.ok(run.settled.result, `the run halts rather than throwing: ${run.settled.error}`);
  assert.match(run.runLogLine.outcome, /^halt: usage limit reached during issue-summary/);
  assert.ok(run.consoleLines.some((line) => line.includes(`--issue #27 --spec ${run.specDirectoryName} --from plan`)), run.consoleLines.join("\n"));
  assert.equal(run.claudeCalls, 0, "the router never ran");
  assert.ok(!existsSync(join(run.specDirectory, "issue-summary.md")));
  assert.deepEqual(summaryStatusLines(run.consoleLines).filter((line) => /continuing/.test(line)), []);
  assert.equal(summaryStageEntry(run.runLogLine).costUsd, 0.0042);
  assert.equal(run.runLogLine.ticketContext.summaryOutcome, "usage-limit");
});

test("an interrupt during the summary call is rethrown, never continued, and logged against the issue-summary step (AC3b)", async () => {
  const { RunInterruptedError } = await import(runInterruptionModulePath);
  const run = await runIssuePipeline({
    askTicketSummary: async () => {
      throw new RunInterruptedError("SIGINT");
    },
  });
  assert.ok(run.settled.error instanceof RunInterruptedError, `rejected with ${run.settled.error}`);
  assert.equal(run.runLogLine.outcome, "error: interrupted by SIGINT during issue-summary");
  assert.equal(run.runLogLine.ticketContext.summaryOutcome, "interrupted");
  assert.deepEqual(summaryStatusLines(run.consoleLines).filter((line) => /continuing/.test(line)), []);
  assert.equal(run.claudeCalls, 0, "the router never ran");
});

test("a summary over 66% of its input is written and committed, then the run halts naming the file, ratio and resume command (AC4d, AC6c)", async () => {
  const run = await runIssuePipeline({
    issueMarkdown: issueMarkdownOfLength(1000),
    askTicketSummary: answer("s".repeat(900)),
  });
  assert.ok(run.settled.result, `the run halts rather than throwing: ${run.settled.error}`);
  assert.equal(readFileSync(join(run.specDirectory, "issue-summary.md"), "utf8"), "s".repeat(900));
  assert.match(git(run.specDirectory, "log", "--format=%s"), /^devpipe: write issue-summary\.md$/m);
  assert.match(run.runLogLine.outcome, /^halt: /);
  const consoleText = run.consoleLines.join("\n");
  assert.ok(run.consoleLines.some((line) => line.includes("issue-summary.md") && line.includes("90.0%")), consoleText);
  assert.match(consoleText, /trim/i);
  assert.ok(consoleText.includes(`--issue #27 --spec ${run.specDirectoryName} --from plan`), consoleText);
  assert.equal(run.claudeCalls, 0, "the halt comes before routing");
  assert.equal(run.runLogLine.ticketContext.summaryOutcome, "over-limit");
  assert.equal(run.runLogLine.ticketContext.summaryRatio, 0.9);
});

test("the percent limit is inclusive and counts issue-extras.md: exactly at it of 1000 characters continues, one over halts (AC4c, AC4d)", async () => {
  const { ticketSummaryPercentLimit } = await import(ticketSummaryModulePath);
  const charactersAtLimit = ticketSummaryPercentLimit * 10;
  const issueOfSixHundred = issueMarkdownOfLength(600);
  const extrasOfFourHundred = "e".repeat(399) + "\n";
  const atLimit = await runIssuePipeline({
    issueMarkdown: issueOfSixHundred,
    issueExtrasMarkdown: extrasOfFourHundred,
    askTicketSummary: answer("s".repeat(charactersAtLimit)),
  });
  assert.equal(atLimit.claudeCalls, 1, "at the limit the run continues to routing");
  assert.equal(atLimit.runLogLine.ticketContext.summaryOutcome, "written");
  assert.equal(atLimit.runLogLine.ticketContext.summaryRatio, charactersAtLimit / 1000);
  const overLimit = await runIssuePipeline({
    issueMarkdown: issueOfSixHundred,
    issueExtrasMarkdown: extrasOfFourHundred,
    askTicketSummary: answer("s".repeat(charactersAtLimit + 1)),
  });
  assert.equal(overLimit.claudeCalls, 0, "one character over halts");
  assert.match(overLimit.runLogLine.outcome, /^halt: /);
  assert.ok(overLimit.consoleLines.some((line) => line.includes(`${ticketSummaryPercentLimit}.1%`)), overLimit.consoleLines.join("\n"));
});

test("the run log records the cap counts, the summary's outcome and ratio, and its stage entry, schema 1 (AC6c, AC2b)", async () => {
  const { ticketSummaryModelIdentifier } = await import(ticketSummaryModulePath);
  const run = await runIssuePipeline({
    issueMarkdown: issueMarkdownOfLength(1000),
    askTicketSummary: answer("s".repeat(300)),
  });
  assert.equal(run.runLogLine.schemaVersion, 1);
  assert.deepEqual(run.runLogLine.ticketContext, {
    omittedCommentCount: 3,
    omittedChildCount: 1,
    omittedLinkedCount: 2,
    omittedRemoteLinkCount: 4,
    truncatedTextCount: 1,
    summaryOutcome: "written",
    summaryRatio: 0.3,
  });
  const stageEntry = summaryStageEntry(run.runLogLine);
  assert.equal(stageEntry.modelIdentifier, ticketSummaryModelIdentifier);
  assert.equal(stageEntry.costUsd, 0.0123);
  assert.equal(stageEntry.durationMs, 42);
  assert.equal(stageEntry.endedEarly, null);
  assert.equal(run.runLogLine.totalCostUsd, 0.0123);
});

test("a resume after a halted summary neither resummarizes nor re-checks the limit, and routes (AC7)", async () => {
  const halted = await runIssuePipeline({
    issueMarkdown: issueMarkdownOfLength(1000),
    askTicketSummary: answer("s".repeat(900)),
  });
  assert.match(halted.runLogLine.outcome, /^halt: /, "precondition: the first run halted on the ratio");
  const resumed = await runIssuePipeline({
    checkoutDirectory: halted.checkoutDirectory,
    issueMarkdown: issueMarkdownOfLength(1000),
    askTicketSummary: answer("s".repeat(900)),
    extraOptions: { resumeSpecDirectoryName: halted.specDirectoryName, startNode: "plan" },
  });
  assert.deepEqual(resumed.summaryCalls, [], "no resummarize on resume");
  assert.equal(resumed.claudeCalls, 1, "no ratio halt on resume: the run went on to routing");
  assert.ok(!/^halt: /.test(resumed.runLogLine.outcome), resumed.runLogLine.outcome);
  assert.equal(readFileSync(join(halted.specDirectory, "issue-summary.md"), "utf8"), "s".repeat(900));
  assert.equal(git(halted.specDirectory, "log", "-1", "--format=%s", "--", "issue-summary.md"), "devpipe: write issue-summary.md");
});

test("an owner's trim of a halted summary is committed as `human: edit issue-summary.md` (AC7b)", async () => {
  const { collectHumanSpecEdits } = await import(specRepositoryModulePath);
  const halted = await runIssuePipeline({
    issueMarkdown: issueMarkdownOfLength(1000),
    askTicketSummary: answer("s".repeat(900)),
  });
  assert.match(git(halted.specDirectory, "log", "--format=%s"), /^devpipe: write issue-summary\.md$/m, "precondition: code committed it");
  writeFileSync(join(halted.specDirectory, "issue-summary.md"), "s".repeat(500));
  collectHumanSpecEdits(halted.specDirectory);
  assert.equal(git(halted.specDirectory, "log", "-1", "--format=%s"), "human: edit issue-summary.md");
});

test("askTicketSummary makes one query() on the summary model with no tools and no MCP server (AC2)", async () => {
  const { askTicketSummary, ticketSummaryModelIdentifier } = await import(ticketSummaryModulePath);
  const { sonnetModelIdentifier } = await import("../../dist/routing/router.js");
  assert.equal(ticketSummaryModelIdentifier, sonnetModelIdentifier);
  writeFileSync(claudeArgumentLogPath, "");
  const workingDirectory = mkdtempSync(join(tmpdir(), "devpipe-summary-ask-"));
  await assert.rejects(askTicketSummary(`${issueMarkdownText}`, workingDirectory));
  const invocations = readFileSync(claudeArgumentLogPath, "utf8").split("---\n").filter((block) => block.trim() !== "");
  assert.equal(invocations.length, 1, "one CLI session");
  const cliArguments = invocations[0].split("\n").filter(Boolean);
  assert.ok(cliArguments.includes(`--model=${ticketSummaryModelIdentifier}`), cliArguments.join(" "));
  assert.ok(cliArguments.includes("--disallowedTools=*"), cliArguments.join(" "));
  assert.ok(cliArguments.includes("--max-turns=2"), cliArguments.join(" "));
  assert.ok(!cliArguments.some((argument) => argument.startsWith("--mcp-config")), "no MCP server");
  assert.ok(!cliArguments.some((argument) => /^--allowedTools=./.test(argument)), "no allowed tool");
});
