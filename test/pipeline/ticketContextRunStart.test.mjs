import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeTrackerClis } from "../helpers/fakeTrackerCli.mjs";

process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));
process.env.DEVPIPE_RUN_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-run-log-")), "runs.jsonl");

// Any model call reaches this binary: it records the attempt and fails, so no test here can spend tokens.
const claudeCallMarkerPath = join(mkdtempSync(join(tmpdir(), "devpipe-claude-calls-")), "claude-called");
const fakeClaudeBinaryPath = join(mkdtempSync(join(tmpdir(), "devpipe-fake-claude-")), "claude");
writeFileSync(fakeClaudeBinaryPath, `#!/bin/sh\necho called >> "${claudeCallMarkerPath}"\nexit 1\n`, { mode: 0o755 });
process.env.DEVPIPE_CLAUDE_BINARY = fakeClaudeBinaryPath;

const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const devpipeEntryPath = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

const issueMarkdownText = "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\nExtras: issue-extras.md\n\nBody.\n";
const issueExtrasText = "# Linked and child tickets of #27\n\n## child #32 — Child task\n\nURL: https://github.com/owner/repo/issues/32\n\nBody of 32.\n";

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout(files = {}) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-ticket-context-run-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  for (const [relativePath, content] of Object.entries(files)) writeFileSync(join(checkoutDirectory, relativePath), content);
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

// specs/0031 replaced 0030's empty summarizeTicketContext seam with the summary call itself:
// these tests stub that call (`askTicketSummary`) and let the fake router end the run.
const summaryTriggeredRecord = {
  summaryTriggered: true,
  omittedCommentCount: 0,
  omittedChildCount: 0,
  omittedLinkedCount: 0,
  omittedRemoteLinkCount: 0,
  truncatedTextCount: 0,
};

async function runThroughSummaryStep(runOptions) {
  const { runPipeline } = await import(pipelineModulePath);
  const checkoutDirectory = committedCheckout();
  const summaryStepCalls = [];
  await assert.rejects(
    runPipeline("Implement github ticket #27: Fetch ticket context.", checkoutDirectory, {
      worktreeEnabled: false,
      interactiveEnabled: false,
      issueReference: "#27",
      ticketContextRecord: summaryTriggeredRecord,
      ...runOptions,
      askTicketSummary: async (summaryPrompt, workingDirectory) => {
        const specDirectory = join(workingDirectory, "specs", readdirSync(join(workingDirectory, "specs")).find((entry) => /^\d{4}-/.test(entry)));
        summaryStepCalls.push({
          specDirectory,
          issueWritten: existsSync(join(specDirectory, "issue.md")),
          extrasWritten: existsSync(join(specDirectory, "issue-extras.md")),
        });
        return { summaryText: "", costUsd: 0, durationMs: 1 };
      },
    }),
    "the fake router ends the run after the summary step",
  );
  return { checkoutDirectory, summaryStepCalls };
}

test("an --issue run writes issue-extras.md beside issue.md, committed in the spec repository, then invokes the summary step (AC5, R9, AC13)", async () => {
  const { summaryStepCalls } = await runThroughSummaryStep({ issueMarkdown: issueMarkdownText, issueExtrasMarkdown: issueExtrasText });
  assert.equal(summaryStepCalls.length, 1);
  const [{ specDirectory, issueWritten, extrasWritten }] = summaryStepCalls;
  assert.ok(issueWritten && extrasWritten, "the summary step runs after both files are written");
  assert.equal(readFileSync(join(specDirectory, "issue-extras.md"), "utf8"), issueExtrasText);
  assert.equal(readFileSync(join(specDirectory, "issue.md"), "utf8"), issueMarkdownText);
  assert.match(git(specDirectory, "log", "--format=%s"), /devpipe: write issue-extras\.md/);
  assert.equal(git(specDirectory, "status", "--porcelain", "--", "issue-extras.md"), "", "committed, so never mistaken for a human edit");
  assert.ok(!existsSync(join(specDirectory, "issue-summary.md")), "an empty summary writes no file");
});

test("an --issue run with no linked or child ticket writes no issue-extras.md and still invokes a triggered summary step (R6, R9)", async () => {
  const { summaryStepCalls } = await runThroughSummaryStep({
    issueMarkdown: "# Ticket #27 — Fetch ticket context\n\nTracker: github\nURL: https://github.com/owner/repo/issues/27\n\nBody.\n",
  });
  assert.equal(summaryStepCalls.length, 1);
  assert.equal(summaryStepCalls[0].extrasWritten, false);
  assert.ok(!existsSync(join(summaryStepCalls[0].specDirectory, "issue-extras.md")));
});

test("an untriggered ticket context makes no summary call and writes no issue-summary.md (AC13, specs/0031 AC1b)", async () => {
  const { checkoutDirectory, summaryStepCalls } = await runThroughSummaryStep({
    issueMarkdown: issueMarkdownText,
    issueExtrasMarkdown: issueExtrasText,
    ticketContextRecord: { ...summaryTriggeredRecord, summaryTriggered: false },
  });
  assert.deepEqual(summaryStepCalls, []);
  const specsDirectory = join(checkoutDirectory, "specs");
  const specDirectory = join(specsDirectory, readdirSync(specsDirectory).find((entry) => /^\d{4}-/.test(entry)));
  assert.ok(existsSync(join(specDirectory, "issue.md")));
  assert.ok(!existsSync(join(specDirectory, "issue-summary.md")));
});

test("`devpipe --issue` fetches the ticket context, writes issue.md and issue-extras.md into the spec folder, and prints a failed part's line (AC5, AC6b, AC8)", async () => {
  const fakeClis = installFakeTrackerClis({
    github: {
      repository: "owner/repo",
      issues: {
        "owner/repo#27": {
          title: "Fetch ticket context",
          body: "Body of the ticket.",
          comments: [{ id: 1, author: "ana", createdAt: "2026-11-01T10:00:00Z", body: "A comment." }],
          subIssues: ["owner/repo#32"],
          blockedBy: ["owner/repo#31"],
        },
        "owner/repo#31": { title: "Unreachable prerequisite", body: "Body of 31." },
        "owner/repo#32": { title: "Child task", body: "Body of 32." },
      },
      pullRequests: {},
    },
    failures: [{ cli: "gh", target: "^(issue:owner/repo#31|api:repos/owner/repo/issues/31)$", times: -1, kind: "error" }],
  });
  try {
    const checkoutDirectory = committedCheckout({ ".devpipe.json": JSON.stringify({ tracker: "github" }) });
    const devpipeEnvironment = { ...process.env };
    delete devpipeEnvironment.NODE_TEST_CONTEXT;
    const devpipeRun = spawnSync(process.execPath, [devpipeEntryPath, "--issue", "27", "--no-worktree", "--no-interactive"], {
      cwd: checkoutDirectory,
      env: devpipeEnvironment,
      encoding: "utf8",
      timeout: 120000,
    });
    const combinedOutput = `${devpipeRun.stdout}\n${devpipeRun.stderr}`;
    assert.match(combinedOutput, /^issue: github #27 — Fetch ticket context$/m);
    assert.match(combinedOutput, /^issue: .*#31.* not fetchable — continuing without it$/m);
    const specsDirectory = join(checkoutDirectory, "specs");
    const [specDirectoryName] = readdirSync(specsDirectory).filter((entry) => /^0001-/.test(entry));
    assert.ok(specDirectoryName, combinedOutput);
    const specDirectory = join(specsDirectory, specDirectoryName);
    const issueText = readFileSync(join(specDirectory, "issue.md"), "utf8");
    assert.ok(issueText.includes("Extras: issue-extras.md") && issueText.includes("A comment."), issueText);
    assert.ok(readFileSync(join(specDirectory, "issue-extras.md"), "utf8").includes("Body of 32."));
    assert.ok(!existsSync(join(specDirectory, "issue-summary.md")));
  } finally {
    fakeClis.restore();
  }
});
