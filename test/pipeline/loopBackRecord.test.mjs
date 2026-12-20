import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureConsoleLines } from "../helpers/fakeTrackerCli.mjs";
import { installFakeStageClaude } from "../helpers/fakeStageClaude.mjs";

// specs/0046: loop-backs are rows of one table, every traversal is a line of edges.md in the
// spec folder, and the soft caps count from that record — so they hold across resumes. Runs go
// through the real transition loop with a fake Claude CLI (zero tokens) at the trivial tier,
// the shortest path to implement and review: plan, research, then solution and tdd skipped.
// Validation commands are scripts outside the checkout that count their own attempts, so a
// test chooses which attempt fails and whether two failures print the same report.
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));
process.env.DEVPIPE_OBSERVATIONS_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-observations-")), "observations.jsonl");
delete process.env.MILVUS_ADDRESS;
const fakeClaude = installFakeStageClaude();

const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const nodesModulePath = "../../dist/pipeline/nodes.js";
const specLintModulePath = "../../dist/specification/specLint.js";
const routerModulePath = "../../dist/routing/router.js";
const { sonnetModelIdentifier, opusModelIdentifier, fableModelIdentifier } = await import(routerModulePath);

const taskText = "Add a clamp function constraining a number to an inclusive range.";
const resolvedRequirements =
  "# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp(value, low, high) bounds value to [low, high].\n\n## Open questions\n\nOPEN: Inclusive bounds?\nDECIDED: inclusive — owner.\n";
const webQuestionLine = "NEEDS-WEB: Does Math.min coerce strings?";
const needsWebRequirements = `# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp bounds value.\n\n## Open questions\n\n${webQuestionLine}\n`;
const researchDocument = "# Research\n\n- src/calculator.js holds every function.\n";
const throughResearch = {
  plan: { write: { "requirements.md": resolvedRequirements } },
  research: { write: { "research.md": researchDocument } },
};
const requestChangesReview = {
  write: {
    "review.md": "# Review\n\nOne finding.\n\nVERDICT: REQUEST_CHANGES\n",
    "review-tier-1.md": "# Tier 1 — Must review\n",
  },
};
const reviewHaltPattern = /^halt: review ended without writing review\.md/;

const rating = (complexityTier) => ({
  complexityTier,
  costUsd: 0.001,
  durationMs: 1,
  selfReport: { judgedContextLevel: 1, contextSufficiency: "enough", contextWhy: "the task sentence suffices" },
});

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout(files = {}) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-loop-back-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  for (const [relativePath, content] of Object.entries(files)) writeFileSync(join(checkoutDirectory, relativePath), content);
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

// A validation command whose body sees `attempt`, 1 on its first run, counted across every
// devpipe invocation that runs it.
function validationScript(attemptBody) {
  const scriptDirectory = mkdtempSync(join(tmpdir(), "devpipe-loop-back-validate-"));
  const scriptPath = join(scriptDirectory, "validate.mjs");
  const counterPath = join(scriptDirectory, "attempts");
  writeFileSync(
    scriptPath,
    `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const counterPath = ${JSON.stringify(counterPath)};
const attempt = (existsSync(counterPath) ? Number(readFileSync(counterPath, "utf8")) : 0) + 1;
writeFileSync(counterPath, String(attempt));
${attemptBody}
`,
  );
  return `node ${scriptPath}`;
}

// Every failure differs in a significant number, so none is a stall.
const failsEveryTime = `console.log("failing tests: " + attempt); process.exit(1);`;
const failsOnAttempts = (failingAttempts) =>
  `if (${JSON.stringify(failingAttempts)}.includes(attempt)) { console.log("failing tests: " + attempt); process.exit(1); }`;
// Each attempt prints the same failure apart from what AC8 masks: ANSI codes (on odd attempts
// only), trailing whitespace, durations (ms, s, m, and node:test's duration_ms) and timestamps.
const failsUnchanged = `const paintRed = (text) => attempt % 2 === 1 ? "\\u001b[31m" + text + "\\u001b[0m" : text;
console.log(paintRed("not ok 1 - clamp bounds value") + " ".repeat(attempt));
console.log("# fail 1");
console.log("    at test/clamp.test.mjs:42:7");
console.log("finished in " + attempt * 7 + "ms, total " + attempt + ".5s, " + attempt + "m wall");
console.log("# duration_ms " + attempt * 3 + ".1");
console.log("started " + new Date(Date.UTC(2026, 11, 20, 10, attempt, 5)).toISOString() + " at 10:0" + attempt + ":33");
process.exit(1);`;
const devpipeConfig = (config) => ({ ".devpipe.json": JSON.stringify(config) });

async function runDevpipe({
  checkoutDirectory,
  resumeSpecDirectoryName,
  startNode,
  firstTier = "trivial",
  secondTier = "trivial",
  stages = throughResearch,
  options = {},
}) {
  fakeClaude.configure({ stages });
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-loop-back-log-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  const { runPipeline } = await import(pipelineModulePath);
  let settled;
  const { capturedLines } = await captureConsoleLines(async () => {
    try {
      settled = {
        result: await runPipeline(resumeSpecDirectoryName ? "" : taskText, checkoutDirectory, {
          worktreeEnabled: false,
          interactiveEnabled: false,
          resumeSpecDirectoryName,
          startNode,
          classifyTask: async () => rating(firstTier),
          classifyRequirements: async () => rating(secondTier),
          ...options,
        }),
      };
    } catch (error) {
      settled = { error };
    }
  });
  const specsDirectory = join(checkoutDirectory, "specs");
  const specDirectoryName =
    resumeSpecDirectoryName ?? (existsSync(specsDirectory) ? readdirSync(specsDirectory).find((entry) => /^\d{4}-/.test(entry)) : undefined);
  const specDirectory = specDirectoryName ? join(specsDirectory, specDirectoryName) : undefined;
  const runLogLines = existsSync(runLogPath)
    ? readFileSync(runLogPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  return {
    checkoutDirectory,
    settled,
    consoleLines: capturedLines.flatMap((line) => line.split("\n")).map(withoutAnsi),
    stageCalls: fakeClaude.stageCalls(),
    specDirectoryName,
    specDirectory,
    runLogLine: runLogLines.at(-1),
    outcome: runLogLines.at(-1)?.outcome ?? `no run-log line; ${settled.error?.message ?? "settled"}`,
  };
}

const resumeOf = (run, startNode, options = {}) => ({
  checkoutDirectory: run.checkoutDirectory,
  resumeSpecDirectoryName: run.specDirectoryName,
  startNode,
  options,
});

function withoutAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

const stageNames = (run) => run.stageCalls.map((call) => call.stageName);
const stageModels = (run, stageName) => run.stageCalls.filter((call) => call.stageName === stageName).map((call) => call.model);
const resumeLines = (run) => run.consoleLines.filter((line) => line.includes("devpipe") && line.includes("--spec "));
const describeRun = (run) => `${run.outcome}\n${run.consoleLines.join("\n")}`;
const haltText = (run) => {
  const haltLineIndex = run.consoleLines.findLastIndex((line) => line.includes("■ HALT"));
  return haltLineIndex === -1 ? "" : run.consoleLines.slice(haltLineIndex).join("\n");
};
const bannerLines = (run, stageName) =>
  run.consoleLines.filter((line) => line.includes("━━") && new RegExp(`(^|\\s)${stageName}(?=\\s)`).test(line));

const edgesPath = (run) => join(run.specDirectory, "edges.md");
const edgesRecord = (run) => (existsSync(edgesPath(run)) ? readFileSync(edgesPath(run), "utf8") : "");
// The line syntax solution.md decided: `- <ISO timestamp> <kind> <edge> · …`, fields split by ` · `.
const traversePattern = /^- (\S+) traverse (\S+) · edge (\d+) · run (\d+) · model (\S+) · trigger (.+)$/;
const haltPattern = /^- (\S+) halt (\S+) · tripped (edge\+run|edge|run) · edge (\d+)\/(\d+) · run (\d+)\/(\d+)$/;
const grantPattern = /^- (\S+) grant (\S+) · edge \+(\d+) · run \+(\d+)$/;
const eventKinds = (run) =>
  edgesRecord(run)
    .split("\n")
    .map((line) => /^- \S+ (traverse|halt|grant) /.exec(line)?.[1])
    .filter(Boolean);
const parsedLines = (run, pattern) =>
  edgesRecord(run)
    .split("\n")
    .map((line) => pattern.exec(line))
    .filter(Boolean);
const traversals = (run) =>
  parsedLines(run, traversePattern).map(([, timestamp, edgeName, edgeCount, runCount, model, trigger]) => ({
    timestamp,
    edgeName,
    edgeCount: Number(edgeCount),
    runCount: Number(runCount),
    model,
    trigger,
  }));
const halts = (run) =>
  parsedLines(run, haltPattern).map(([, , edgeName, tripped, edgeCount, edgeAllowance, runCount, runAllowance]) =>
    [edgeName, tripped, `${edgeCount}/${edgeAllowance}`, `${runCount}/${runAllowance}`].join(" "),
  );
const grants = (run) =>
  parsedLines(run, grantPattern).map(([, , edgeName, edgeGrant, runGrant]) => `${edgeName} edge +${edgeGrant} run +${runGrant}`);

// A run whose every validation fails differently: validate → implement twice, then its cap.
async function validateCapHalt() {
  const validationCommand = validationScript(failsEveryTime);
  const run = await runDevpipe({ checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationCommand] })) });
  return { ...run, validationCommand };
}
let sharedValidateCapHaltPromise;
const sharedValidateCapHalt = () => (sharedValidateCapHaltPromise ??= validateCapHalt());

test("the loop-back table holds the four shipped rows with their soft caps, and the run cap defaults to 5 (AC1)", { todo: true }, async () => {
  const { loopBackEdges, defaultMaximumLoopBacksPerRun } = await import(nodesModulePath);
  assert.deepEqual(
    loopBackEdges.map(({ edgeName, fromNode, toNode, softCap }) => ({ edgeName, fromNode, toNode, softCap })),
    [
      { edgeName: "validate→implement", fromNode: "validate", toNode: "implement", softCap: 2 },
      { edgeName: "review→implement", fromNode: "review", toNode: "implement", softCap: 2 },
      { edgeName: "plan→web-research", fromNode: "plan", toNode: "web-research", softCap: 1 },
      { edgeName: "research→web-research", fromNode: "research", toNode: "web-research", softCap: 1 },
    ],
  );
  for (const loopBackEdge of loopBackEdges) assert.ok(loopBackEdge.trigger, `${loopBackEdge.edgeName} names its trigger`);
  assert.equal(defaultMaximumLoopBacksPerRun, 5);
});

test("each validate → implement traversal appends one edges.md line: date, edge, edge and run counts, model in force, failing command (AC2)", { todo: true }, async () => {
  const run = await sharedValidateCapHalt();
  assert.deepEqual(stageModels(run, "implement"), [sonnetModelIdentifier, opusModelIdentifier, opusModelIdentifier], describeRun(run));
  const recorded = traversals(run);
  assert.deepEqual(
    recorded.map(({ edgeName, edgeCount, runCount, model }) => ({ edgeName, edgeCount, runCount, model })),
    [
      { edgeName: "validate→implement", edgeCount: 1, runCount: 1, model: sonnetModelIdentifier },
      { edgeName: "validate→implement", edgeCount: 2, runCount: 2, model: opusModelIdentifier },
    ],
    edgesRecord(run),
  );
  for (const { timestamp, trigger } of recorded) {
    assert.ok(!Number.isNaN(Date.parse(timestamp)), `a date leads the line: ${timestamp}`);
    assert.ok(trigger.includes(run.validationCommand), `the trigger names the failing command: ${trigger}`);
  }
});

test("every edges.md write is a code commit in the spec folder's repository (AC2)", { todo: true }, async () => {
  const run = await sharedValidateCapHalt();
  const subjects = git(run.specDirectory, "log", "--format=%s", "--", "edges.md").split("\n").filter(Boolean);
  assert.ok(subjects.length >= 3, `two traversals and a halt, each committed: ${subjects.join(" | ")}`);
  for (const subject of subjects) assert.equal(subject, "devpipe: write edges.md");
  assert.equal(git(run.specDirectory, "status", "--porcelain", "--", "edges.md"), "", "nothing left uncommitted");
});

test("validate → implement at its cap halts naming the edge, both counts and allowances, keeps --retry-context validation.md and the final report (AC4)", { todo: true }, async () => {
  const run = await sharedValidateCapHalt();
  assert.match(run.outcome, /^halt: /, describeRun(run));
  const halted = haltText(run);
  assert.match(halted, /validate→implement/);
  assert.match(halted, /2\/2/);
  assert.match(halted, /run 2\/5/);
  assert.ok(
    resumeLines(run).some((line) => line.includes("--from implement") && line.includes("--retry-context validation.md")),
    resumeLines(run).join("\n"),
  );
  const validationReport = readFileSync(join(run.specDirectory, "validation.md"), "utf8");
  assert.match(validationReport, /final attempt/);
  assert.match(validationReport, /failing tests: 3/);
  assert.deepEqual(halts(run), ["validate→implement edge 2/2 2/5"], edgesRecord(run));
});

test("an implement entered through validate → implement shows the edge and run counts against their allowances in its banner (AC7)", { todo: true }, async () => {
  const run = await sharedValidateCapHalt();
  const implementBanners = bannerLines(run, "implement");
  assert.equal(implementBanners.length, 3, describeRun(run));
  assert.doesNotMatch(implementBanners[0], /→/, "the first implement was not entered through an edge");
  assert.match(implementBanners[1], /validate→implement 1\/2 · run 1\/5/);
  assert.match(implementBanners[2], /validate→implement 2\/2 · run 2\/5/);
});

test("lintSpecFolder reports nothing for edges.md, even past the line cap (AC10)", { todo: true }, async () => {
  const run = await validateCapHalt();
  const record = edgesRecord(run);
  const firstTraverseLine = record.split("\n").find((line) => traversePattern.test(line));
  assert.ok(firstTraverseLine, `edges.md holds a traverse line:\n${record}`);
  writeFileSync(edgesPath(run), record + `${firstTraverseLine}\n`.repeat(170));
  const { lintSpecFolder } = await import(specLintModulePath);
  const edgeFindings = lintSpecFolder(run.specDirectory).filter((finding) => finding.fileName === "edges.md");
  assert.deepEqual(edgeFindings, []);
});

test("resuming a cap halt appends one grant line before any traversal, and counting continues from the record (AC3, AC6)", { todo: true }, async () => {
  const halted = await validateCapHalt();
  assert.deepEqual(eventKinds(halted), ["traverse", "traverse", "halt"], describeRun(halted));
  const resumed = await runDevpipe(resumeOf(halted, "implement", { retryContextFileName: "validation.md" }));
  assert.deepEqual(eventKinds(resumed), ["traverse", "traverse", "halt", "grant", "traverse", "traverse", "halt"], describeRun(resumed));
  assert.deepEqual(grants(resumed), ["validate→implement edge +2 run +2"]);
  assert.deepEqual(
    traversals(resumed).map(({ edgeCount, runCount }) => `${edgeCount}/${runCount}`),
    ["1/1", "2/2", "3/3", "4/4"],
  );
  assert.deepEqual(halts(resumed).at(-1), "validate→implement edge 4/4 4/7");
  assert.equal(stageModels(resumed, "implement").length, 3, "the tripped retry runs, then the granted batch is spent");
});

test("a resume after a non-cap halt records no grant, and its counts continue at the recorded N (AC3, AC6)", { todo: true }, async () => {
  const validationCommand = validationScript(failsOnAttempts([1, 3]));
  const halted = await runDevpipe({ checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationCommand] })) });
  assert.match(halted.outcome, reviewHaltPattern, describeRun(halted));
  assert.deepEqual(eventKinds(halted), ["traverse"]);
  const resumed = await runDevpipe(resumeOf(halted, "implement"));
  assert.match(resumed.outcome, reviewHaltPattern, describeRun(resumed));
  assert.deepEqual(eventKinds(resumed), ["traverse", "traverse"], "the human's resume into implement is no traversal and earns no grant");
  assert.deepEqual(
    traversals(resumed).map(({ edgeName, edgeCount, runCount }) => `${edgeName} ${edgeCount}/${runCount}`),
    ["validate→implement 1/1", "validate→implement 2/2"],
  );
});

test("a traversal followed by an escalation-approval halt is recorded once; its resume adds neither the line again nor a grant (constraint, AC6)", { todo: true }, async () => {
  const validationCommand = validationScript(failsOnAttempts([1, 2]));
  const checkoutDirectory = committedCheckout(devpipeConfig({ validationCommands: [validationCommand] }));
  const halted = await runDevpipe({
    checkoutDirectory,
    stages: { ...throughResearch, review: requestChangesReview },
  });
  assert.match(halted.outcome, /^halt: escalating implement to .* requires permission/, describeRun(halted));
  assert.deepEqual(
    traversals(halted).map(({ edgeName, edgeCount, runCount }) => `${edgeName} ${edgeCount}/${runCount}`),
    ["validate→implement 1/1", "validate→implement 2/2", "review→implement 1/3"],
    edgesRecord(halted),
  );
  const resumed = await runDevpipe({
    ...resumeOf(halted, "implement", { retryContextFileName: "review.md", implementModelOverride: fableModelIdentifier }),
    stages: {},
  });
  assert.match(resumed.outcome, reviewHaltPattern, describeRun(resumed));
  assert.deepEqual(eventKinds(resumed), ["traverse", "traverse", "traverse"], edgesRecord(resumed));
});

test("the per-run cap halts across two different edges while neither edge is at its allowance (AC5, AC9)", { todo: true }, async () => {
  const validationCommand = validationScript(failsOnAttempts([1, 3]));
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationCommand], maximumLoopBacksPerRun: 2 })),
    stages: { ...throughResearch, review: requestChangesReview },
  });
  assert.deepEqual(stageNames(run), ["plan", "research", "implement", "implement", "review", "implement"], describeRun(run));
  assert.match(run.outcome, /^halt: /);
  const halted = haltText(run);
  assert.match(halted, /run 2\/2/);
  assert.match(halted, /validate→implement/, "names the edge that would have been taken");
  assert.deepEqual(
    traversals(run).map(({ edgeName }) => edgeName),
    ["validate→implement", "review→implement"],
  );
  assert.deepEqual(halts(run), ["validate→implement run 1/2 2/2"], edgesRecord(run));
});

test("the run cap comes from the base commit's .devpipe.json; a run-cap grant grows the run allowance by it, an edge also at its allowance by its own cap (AC5, AC6)", { todo: true }, async () => {
  const validationCommand = validationScript(failsEveryTime);
  const checkoutDirectory = committedCheckout(devpipeConfig({ validationCommands: [validationCommand], maximumLoopBacksPerRun: 1 }));
  const fable = { implementModelOverride: fableModelIdentifier };
  const runCapHalt = await runDevpipe({ checkoutDirectory, options: fable });
  assert.match(haltText(runCapHalt), /run 1\/1/, describeRun(runCapHalt));
  assert.match(haltText(runCapHalt), /validate→implement/);
  // A later commit raising the cap is not the run's base: the run keeps the cap it started with.
  writeFileSync(join(checkoutDirectory, ".devpipe.json"), JSON.stringify({ validationCommands: [validationCommand], maximumLoopBacksPerRun: 9 }));
  git(checkoutDirectory, "commit", "-q", "-am", "raise the run cap");
  const bothCapsHalt = await runDevpipe(resumeOf(runCapHalt, "implement", { ...fable, retryContextFileName: "validation.md" }));
  const runCapAgain = await runDevpipe(resumeOf(runCapHalt, "implement", { ...fable, retryContextFileName: "validation.md" }));
  assert.deepEqual(
    halts(runCapAgain),
    ["validate→implement run 1/2 1/1", "validate→implement edge+run 2/2 2/2", "validate→implement run 3/4 3/3"],
    `${describeRun(bothCapsHalt)}\n${edgesRecord(runCapAgain)}`,
  );
  assert.deepEqual(grants(runCapAgain), ["validate→implement edge +0 run +1", "validate→implement edge +2 run +1"]);
  assert.deepEqual(eventKinds(runCapAgain), ["traverse", "halt", "grant", "traverse", "halt", "grant", "traverse", "halt"]);
});

test("a present but invalid maximumLoopBacksPerRun halts naming the key and value, never a skipped cap (AC5)", { todo: true }, async () => {
  for (const invalidRunCap of [0, "3"]) {
    const validationCommand = validationScript(failsEveryTime);
    const run = await runDevpipe({
      checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationCommand], maximumLoopBacksPerRun: invalidRunCap })),
    });
    assert.match(run.outcome, /^halt: /, describeRun(run));
    assert.match(haltText(run), /maximumLoopBacksPerRun/);
    assert.deepEqual(traversals(run), [], "no loop-back taken under an invalid cap");
    assert.ok(stageModels(run, "implement").length <= 1, describeRun(run));
  }
});

test("an unchanged validation failure halts as a stall before escalation, recording nothing (AC8)", { todo: true }, async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationScript(failsUnchanged)] })),
  });
  assert.deepEqual(stageModels(run, "implement"), [sonnetModelIdentifier, opusModelIdentifier], describeRun(run));
  assert.match(run.outcome, /^halt: /);
  assert.match(haltText(run), /unchanged/);
  assert.deepEqual(eventKinds(run), ["traverse"], "only the first failure's traversal; the stall records no line");
  assert.equal(run.runLogLine.escalations.length, 1, "no same-model retry spent on the stall");
  assert.ok(
    resumeLines(run).some((line) => line.includes("--from implement") && line.includes("--retry-context validation.md")),
    resumeLines(run).join("\n"),
  );
  assert.match(readFileSync(join(run.specDirectory, "validation.md"), "utf8"), /not ok 1 - clamp bounds value/);
});

test("the first validate failure after a resume is never a stall, and a stall halt earns no grant (AC8, AC6)", { todo: true }, async () => {
  const stalled = await runDevpipe({
    checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationScript(failsUnchanged)] })),
  });
  assert.match(haltText(stalled), /unchanged/, describeRun(stalled));
  const resumed = await runDevpipe(resumeOf(stalled, "implement", { retryContextFileName: "validation.md" }));
  assert.equal(stageModels(resumed, "implement").length, 2, describeRun(resumed));
  assert.match(haltText(resumed), /unchanged/);
  assert.deepEqual(eventKinds(resumed), ["traverse", "traverse"], edgesRecord(resumed));
});

test("a malformed edges.md halts naming the file, never read as zero (AC9)", { todo: true }, async () => {
  const validationCommand = validationScript(failsOnAttempts([2]));
  const halted = await runDevpipe({ checkoutDirectory: committedCheckout(devpipeConfig({ validationCommands: [validationCommand] })) });
  assert.match(halted.outcome, reviewHaltPattern, describeRun(halted));
  writeFileSync(join(halted.specDirectory, "edges.md"), "# Loop-back record (code-written; a hand edit binds)\n\n- three loops happened, trust me\n");
  const resumed = await runDevpipe(resumeOf(halted, "validate"));
  assert.match(resumed.outcome, /^halt: /, describeRun(resumed));
  assert.match(haltText(resumed), /edges\.md/);
  assert.match(haltText(resumed), /three loops happened, trust me/, "names the bad line");
  assert.deepEqual(stageNames(resumed), [], "no implement run on an unreadable record");
});

test("a hand-deleted edges.md resets the counts, commits as a human edit and is not announced to the next stage (constraint)", { todo: true }, async () => {
  const halted = await validateCapHalt();
  assert.ok(existsSync(edgesPath(halted)), describeRun(halted));
  rmSync(edgesPath(halted));
  const resumed = await runDevpipe(resumeOf(halted, "implement", { retryContextFileName: "validation.md" }));
  assert.ok(git(resumed.specDirectory, "log", "--format=%s").split("\n").includes("human: edit edges.md"));
  const firstImplementCall = resumed.stageCalls.find((call) => call.stageName === "implement");
  assert.doesNotMatch(firstImplementCall.userPrompt, /edges\.md/);
  assert.doesNotMatch(firstImplementCall.userPrompt, /The human edited these spec files/);
  assert.deepEqual(eventKinds(resumed), ["traverse", "traverse", "halt"], edgesRecord(resumed));
  assert.deepEqual(traversals(resumed).map(({ edgeCount, runCount }) => `${edgeCount}/${runCount}`), ["1/1", "2/2"]);
});

test("review → implement → review → implement through the fake CLI halts at the cap with the VERDICT lines and --retry-context review.md (AC4, AC9)", { todo: true }, async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { ...throughResearch, review: requestChangesReview },
  });
  assert.deepEqual(
    stageNames(run),
    ["plan", "research", "implement", "review", "implement", "review", "implement", "review"],
    describeRun(run),
  );
  assert.match(run.outcome, /^halt: /);
  const halted = haltText(run);
  assert.match(halted, /review→implement/);
  assert.match(halted, /2\/2/);
  assert.match(halted, /VERDICT: REQUEST_CHANGES/);
  assert.ok(
    resumeLines(run).some((line) => line.includes("--from implement") && line.includes("--retry-context review.md")),
    resumeLines(run).join("\n"),
  );
  const recorded = traversals(run);
  assert.deepEqual(recorded.map(({ edgeName, edgeCount, runCount }) => `${edgeName} ${edgeCount}/${runCount}`), [
    "review→implement 1/1",
    "review→implement 2/2",
  ]);
  for (const { trigger } of recorded) assert.match(trigger, /VERDICT: REQUEST_CHANGES/);
  assert.deepEqual(halts(run), ["review→implement edge 2/2 2/5"]);
});

test("review banners show the round number and implement banners the review → implement counts (AC7)", { todo: true }, async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { ...throughResearch, review: requestChangesReview },
  });
  const reviewBanners = bannerLines(run, "review");
  assert.equal(reviewBanners.length, 3, describeRun(run));
  reviewBanners.forEach((banner, roundIndex) => assert.match(banner, new RegExp(`round ${roundIndex + 1}\\b`), banner));
  const implementBanners = bannerLines(run, "implement");
  assert.match(implementBanners[1], /review→implement 1\/2 · run 1\/5/);
  assert.match(implementBanners[2], /review→implement 2\/2 · run 2\/5/);
});

test("plan → web-research is recorded once, and a second NEEDS-WEB round halts at its cap with the unresolved lines (AC4)", { todo: true }, async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      plan: { write: { "requirements.md": needsWebRequirements } },
      "web-research": { write: { "web-research.md": "# Web research\n\n- Math.min coerces strings to numbers.\n" } },
    },
  });
  assert.deepEqual(stageNames(run), ["plan", "web-research", "plan"], describeRun(run));
  assert.match(run.outcome, /^halt: /);
  assert.match(haltText(run), /plan→web-research/);
  assert.ok(haltText(run).includes(webQuestionLine), haltText(run));
  assert.ok(resumeLines(run).some((line) => line.includes("--from plan")), resumeLines(run).join("\n"));
  const recorded = traversals(run);
  assert.deepEqual(recorded.map(({ edgeName, edgeCount, runCount }) => `${edgeName} ${edgeCount}/${runCount}`), ["plan→web-research 1/1"]);
  assert.ok(recorded[0].trigger.includes(webQuestionLine), recorded[0].trigger);
  assert.deepEqual(halts(run), ["plan→web-research edge 1/1 1/5"]);
  assert.match(bannerLines(run, "web-research")[0] ?? "", /plan→web-research 1\/1 · run 1\/5/);
});

test("a --stages run records its NEEDS-WEB round and the next --stages run counts it; its validate failure records nothing (AC1, AC9)", { todo: true }, async () => {
  const checkoutDirectory = committedCheckout(devpipeConfig({ validationCommands: [validationScript(failsEveryTime)] }));
  const webResearchAnswer = { write: { "web-research.md": "# Web research\n\n- Math.min coerces strings to numbers.\n" } };
  const firstRound = await runDevpipe({
    checkoutDirectory,
    stages: {
      plan: [{ write: { "requirements.md": needsWebRequirements } }, { write: { "requirements.md": resolvedRequirements } }],
      "web-research": webResearchAnswer,
    },
    options: { onlyStages: ["plan"] },
  });
  assert.equal(firstRound.outcome, "completed (manual stages)", describeRun(firstRound));
  assert.deepEqual(
    traversals(firstRound).map(({ edgeName, edgeCount, runCount, model }) => `${edgeName} ${edgeCount}/${runCount} ${model}`),
    [`plan→web-research 1/1 ${sonnetModelIdentifier}`],
  );

  const implementOnly = await runDevpipe({ ...resumeOf(firstRound), stages: {}, options: { onlyStages: ["implement"] } });
  assert.match(implementOnly.outcome, /^halt: validation failed/, describeRun(implementOnly));
  assert.deepEqual(eventKinds(implementOnly), ["traverse"], "a --stages validate failure halts as today and records nothing");

  const secondRound = await runDevpipe({
    ...resumeOf(firstRound),
    stages: { plan: { write: { "requirements.md": needsWebRequirements } }, "web-research": webResearchAnswer },
    options: { onlyStages: ["plan"] },
  });
  assert.deepEqual(stageNames(secondRound), ["plan"], describeRun(secondRound));
  assert.match(secondRound.outcome, /^halt: /);
  assert.match(haltText(secondRound), /plan→web-research/);
  assert.ok(haltText(secondRound).includes(webQuestionLine));
  assert.ok(resumeLines(secondRound).some((line) => line.includes("--stages plan")), resumeLines(secondRound).join("\n"));
  assert.deepEqual(eventKinds(secondRound), ["traverse", "halt"]);
});
