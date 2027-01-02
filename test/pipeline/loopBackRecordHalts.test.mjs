import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { installFakeStageClaude } from "../helpers/fakeStageClaude.mjs";
import { captureConsoleLines } from "../helpers/fakeTrackerCli.mjs";

// specs/0046 review: what loopBackRecord.test.mjs leaves unpinned — a failure report whose
// numbers sit at line ends, the resume target of each mid-loop unreadable-record halt (a human
// edit of edges.md made while a stage ran), the research → web-research row, and a --stages
// NEEDS-WEB line its round left open. Same harness: the real transition loop, a fake Claude CLI,
// the trivial tier.
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));
process.env.DEVPIPE_OBSERVATIONS_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-observations-")), "observations.jsonl");
delete process.env.MILVUS_ADDRESS;
const fakeClaude = installFakeStageClaude();

const { normalizedFailureReport, worktreeFingerprint } = await import("../../dist/pipeline/validation.js");
const { sonnetModelIdentifier, opusModelIdentifier } = await import("../../dist/routing/router.js");

const taskText = "Add a clamp function constraining a number to an inclusive range.";
const resolvedRequirements = "# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp(value, low, high) bounds value to [low, high].\n";
const webQuestionLine = "NEEDS-WEB: Does Math.min coerce strings?";
const needsWebRequirements = `# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp bounds value.\n\n## Open questions\n\n${webQuestionLine}\n`;
const researchDocument = "# Research\n\n- src/calculator.js holds every function.\n";
const throughResearch = {
  plan: { write: { "requirements.md": resolvedRequirements } },
  research: { write: { "research.md": researchDocument } },
};
const webResearchAnswer = { write: { "web-research.md": "# Web research\n\n- Math.min coerces strings to numbers.\n" } };
const malformedLine = "- a loop happened during the stage, trust me";
const malformedEdgeRecord = `# Loop-back record (code-written; a hand edit binds)\n\n${malformedLine}\n`;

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
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-loop-back-halts-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  for (const [relativePath, content] of Object.entries(files)) writeFileSync(join(checkoutDirectory, relativePath), content);
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

function validationScript(attemptBody) {
  const scriptDirectory = mkdtempSync(join(tmpdir(), "devpipe-loop-back-halts-validate-"));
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
const validationConfig = (attemptBody) => ({ ".devpipe.json": JSON.stringify({ validationCommands: [validationScript(attemptBody)] }) });

async function runDevpipe({ checkoutDirectory, stages = throughResearch, options = {} }) {
  fakeClaude.configure({ stages });
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-loop-back-halts-log-")), "runs.jsonl");
  process.env.DEVPIPE_RUN_LOG = runLogPath;
  const { runPipeline } = await import("../../dist/pipeline/runPipeline.js");
  let settledError;
  const { capturedLines } = await captureConsoleLines(async () => {
    try {
      await runPipeline(taskText, checkoutDirectory, {
        worktreeEnabled: false,
        interactiveEnabled: false,
        classifyTask: async () => rating("trivial"),
        classifyRequirements: async () => rating("trivial"),
        ...options,
      });
    } catch (error) {
      settledError = error;
    }
  });
  const specsDirectory = join(checkoutDirectory, "specs");
  const specDirectory = join(
    specsDirectory,
    readdirSync(specsDirectory).find((entry) => /^\d{4}-/.test(entry)),
  );
  const runLogLines = existsSync(runLogPath)
    ? readFileSync(runLogPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const consoleLines = capturedLines.flatMap((line) => line.split("\n")).map((line) => line.replace(/\u001b\[[0-9;]*m/g, ""));
  const haltLineIndex = consoleLines.findLastIndex((line) => line.includes("■ HALT"));
  return {
    specDirectory,
    consoleLines,
    stageNames: fakeClaude.stageCalls().map((call) => call.stageName),
    implementModels: fakeClaude
      .stageCalls()
      .filter((call) => call.stageName === "implement")
      .map((call) => call.model),
    outcome: runLogLines.at(-1)?.outcome ?? `no run-log line; ${settledError?.message ?? "settled"}`,
    haltText: haltLineIndex === -1 ? "" : consoleLines.slice(haltLineIndex).join("\n"),
    resumeLines: consoleLines.filter((line) => line.includes("devpipe") && line.includes("--spec ")),
  };
}

const describeRun = (run) => `${run.outcome}\n${run.consoleLines.join("\n")}`;
const edgesRecord = (run) => {
  const edgesPath = join(run.specDirectory, "edges.md");
  return existsSync(edgesPath) ? readFileSync(edgesPath, "utf8") : "";
};
const recordedTraversals = (run) =>
  edgesRecord(run)
    .split("\n")
    .map((line) => /^- \S+ traverse (\S+) · edge (\d+) · run (\d+) · model \S+ · trigger (.+)$/.exec(line))
    .filter(Boolean)
    .map(([, edgeName, edgeCount, runCount, trigger]) => ({ edgeName, counts: `${edgeCount}/${runCount}`, trigger }));

const recordedEvents = (run) =>
  edgesRecord(run)
    .split("\n")
    .map((line) => /^- \S+ ((?:traverse|halt|grant) .+)$/.exec(line)?.[1].replace(/ · model .*$/, ""))
    .filter(Boolean);

function assertUnreadableRecordHalt(run, expectedResumeTarget) {
  assert.match(run.outcome, /^halt: edges\.md is malformed/, describeRun(run));
  assert.ok(run.haltText.includes(malformedLine), `names the bad line:\n${run.haltText}`);
  assert.ok(
    run.resumeLines.some((line) => line.endsWith(expectedResumeTarget)),
    `resumes with ${expectedResumeTarget}:\n${run.resumeLines.join("\n")}`,
  );
}

test("a number at a line end stays significant when the next line opens with a unit-like word (AC8)", () => {
  assert.notEqual(normalizedFailureReport("failing 3\nm here"), normalizedFailureReport("failing 4\nm here"));
  assert.notEqual(normalizedFailureReport("failing 3\ns here"), normalizedFailureReport("failing 4\ns here"));
  assert.notEqual(normalizedFailureReport("duration_ms\n3"), normalizedFailureReport("duration_ms\n4"));
  assert.equal(
    normalizedFailureReport("Time: 1.234 s"),
    normalizedFailureReport("Time: 9.8 s"),
    "one space before the unit is still a duration",
  );
});

test("coverage figures that differ between runs of an unchanged tree are masked; whole numbers beside them stay significant", () => {
  const coverageTail = (branchTotal, uncoveredLine, floorReading) =>
    [
      `ℹ src/forge/github.ts | 61.20 | ${branchTotal} | 55.00 | 12-${uncoveredLine}`,
      `ℹ all files | 90.74 | ${branchTotal} | 92.10 |`,
      `coverage floor: ${floorReading}% branch coverage does not meet threshold of 80%.`,
    ].join("\n");
  assert.equal(normalizedFailureReport(coverageTail("88.44", 40, "79.98")), normalizedFailureReport(coverageTail("88.41", 40, "79.95")));
  assert.notEqual(
    normalizedFailureReport(coverageTail("88.44", 40, "79.98")),
    normalizedFailureReport(coverageTail("88.44", 41, "79.98")),
    "an uncovered line number",
  );
  assert.notEqual(normalizedFailureReport("threshold of 80%."), normalizedFailureReport("threshold of 85%."), "a whole-number threshold");
  assert.notEqual(normalizedFailureReport("| 3 | failed"), normalizedFailureReport("| 4 | failed"), "a whole-number cell");
});

test("validation failures differing only in a line-final number traverse instead of stalling (AC8)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(
      validationConfig(`console.log("failing tests: " + attempt + "\\nm odule load order"); process.exit(1);`),
    ),
  });
  assert.deepEqual(run.stageNames, ["plan", "research", "implement", "implement", "implement"], describeRun(run));
  assert.doesNotMatch(run.haltText, /unchanged/);
  assert.deepEqual(
    recordedTraversals(run).map(({ edgeName, counts }) => `${edgeName} ${counts}`),
    ["validate→implement 1/1", "validate→implement 2/2"],
  );
});

test("an edges.md made unreadable while implement ran halts at the validate decision and resumes --from validate (AC9)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(validationConfig(`console.log("failing tests: " + attempt); process.exit(1);`)),
    stages: { ...throughResearch, implement: { write: { "edges.md": malformedEdgeRecord } } },
  });
  assert.deepEqual(run.stageNames, ["plan", "research", "implement"], describeRun(run));
  assertUnreadableRecordHalt(run, "--from validate");
});

test("an edges.md made unreadable while review ran halts at the review decision and resumes --from review (AC9)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      ...throughResearch,
      review: {
        write: {
          "review.md": "# Review\n\nOne finding.\n\nVERDICT: REQUEST_CHANGES\n",
          "review-tier-1.md": "# Tier 1 — Must review\n",
          "edges.md": malformedEdgeRecord,
        },
      },
    },
  });
  assert.deepEqual(run.stageNames, ["plan", "research", "implement", "review"], describeRun(run));
  assertUnreadableRecordHalt(run, "--from review");
});

test("an edges.md made unreadable while a NEEDS-WEB emitter ran halts at its decision and resumes --from the emitter (AC9)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      plan: { write: { "requirements.md": needsWebRequirements, "edges.md": malformedEdgeRecord } },
      "web-research": webResearchAnswer,
    },
  });
  assert.deepEqual(run.stageNames, ["plan"], describeRun(run));
  assertUnreadableRecordHalt(run, "--from plan");
});

test("a --stages NEEDS-WEB decision over an unreadable edges.md halts and resumes --stages from the emitter (AC9)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      plan: { write: { "requirements.md": needsWebRequirements, "edges.md": malformedEdgeRecord } },
      research: { write: { "research.md": researchDocument } },
      "web-research": webResearchAnswer,
    },
    options: { onlyStages: ["plan", "research"] },
  });
  assert.deepEqual(run.stageNames, ["plan"], describeRun(run));
  assertUnreadableRecordHalt(run, "--stages plan,research");
});

test("research → web-research is recorded with its NEEDS-WEB trigger, and research folds the answer in (AC2, AC4)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      plan: throughResearch.plan,
      research: [{ write: { "research.md": `${researchDocument}\n${webQuestionLine}\n` } }, { write: { "research.md": researchDocument } }],
      "web-research": webResearchAnswer,
    },
  });
  assert.deepEqual(run.stageNames.slice(0, 4), ["plan", "research", "web-research", "research"], describeRun(run));
  const recorded = recordedTraversals(run);
  assert.deepEqual(
    recorded.map(({ edgeName, counts }) => `${edgeName} ${counts}`),
    ["research→web-research 1/1"],
    edgesRecord(run),
  );
  assert.ok(recorded[0].trigger.includes(webQuestionLine), recorded[0].trigger);
});

test("a --stages NEEDS-WEB line its round left open halts at the cap, never passing to the next listed stage (AC1, AC4)", async () => {
  const stillAsking = { write: { "requirements.md": needsWebRequirements } };
  const laterStages = { research: { write: { "research.md": researchDocument } }, "web-research": webResearchAnswer };
  const checkoutDirectory = committedCheckout();
  const halted = await runDevpipe({
    checkoutDirectory,
    stages: { plan: stillAsking, ...laterStages },
    options: { onlyStages: ["plan", "research"] },
  });
  assert.deepEqual(halted.stageNames, ["plan", "web-research", "plan"], describeRun(halted));
  assert.match(halted.outcome, /^halt: NEEDS-WEB lines remain in requirements\.md/, describeRun(halted));
  assert.match(halted.haltText, /plan→web-research 1\/1 · run 1\/5/);
  assert.ok(halted.haltText.includes(webQuestionLine), `prints the open line:\n${halted.haltText}`);
  assert.ok(
    halted.resumeLines.some((line) => line.endsWith("--stages plan,research")),
    `resumes --stages from the emitter:\n${halted.resumeLines.join("\n")}`,
  );
  assert.deepEqual(recordedEvents(halted), [
    "traverse plan→web-research · edge 1 · run 1",
    "halt plan→web-research · tripped edge · edge 1/1 · run 1/5",
  ]);

  // The resume's grant buys one more round in the same invocation; the line resolved on that
  // round's retry lets the list move on.
  const resumed = await runDevpipe({
    checkoutDirectory,
    stages: { plan: [stillAsking, throughResearch.plan], ...laterStages },
    options: { onlyStages: ["plan", "research"], resumeSpecDirectoryName: basename(halted.specDirectory) },
  });
  assert.equal(resumed.outcome, "completed (manual stages)", describeRun(resumed));
  assert.deepEqual(resumed.stageNames, ["plan", "web-research", "plan", "research"]);
  assert.deepEqual(recordedEvents(resumed), [
    "traverse plan→web-research · edge 1 · run 1",
    "halt plan→web-research · tripped edge · edge 1/1 · run 1/5",
    "grant plan→web-research · edge +1 · run +1",
    "traverse plan→web-research · edge 2 · run 2",
  ]);
});

// PR #81 review: five defects found outside the run, each pinned by a test that failed before.
const failsEveryTime = `console.log("failing tests: " + attempt); process.exit(1);`;
const failsIdentically = `console.log("not ok 1 - clamp bounds value\\n# fail 1"); process.exit(1);`;
const requestChangesReview = {
  write: { "review.md": "# Review\n\nOne finding.\n\nVERDICT: REQUEST_CHANGES\n", "review-tier-1.md": "# Tier 1 — Must review\n" },
};
const resumeOf = (run, startNode, options = {}) => ({
  checkoutDirectory: dirname(dirname(run.specDirectory)),
  options: { resumeSpecDirectoryName: basename(run.specDirectory), startNode, ...options },
});

test("a NEEDS-WEB round cut short before web-research wrote its answer is not counted: the resume runs the round, no cap halt (review 1)", async () => {
  const unanswered = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { plan: { write: { "requirements.md": needsWebRequirements } }, "web-research": {} },
  });
  assert.match(unanswered.outcome, /^halt: web-research ended without writing web-research\.md/, describeRun(unanswered));
  assert.deepEqual(recordedEvents(unanswered), [], "the unfinished round records nothing");
  const resumed = await runDevpipe({
    ...resumeOf(unanswered, "plan"),
    stages: {
      plan: [{ write: { "requirements.md": needsWebRequirements } }, throughResearch.plan],
      research: throughResearch.research,
      "web-research": webResearchAnswer,
    },
  });
  assert.deepEqual(resumed.stageNames.slice(0, 4), ["plan", "web-research", "plan", "research"], describeRun(resumed));
  assert.doesNotMatch(resumed.outcome, /NEEDS-WEB/);
  assert.deepEqual(recordedEvents(resumed), ["traverse plan→web-research · edge 1 · run 1"]);
});

test("a --stages NEEDS-WEB round cut short is not counted either (review 1)", async () => {
  const unanswered = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { plan: { write: { "requirements.md": needsWebRequirements } }, "web-research": {} },
    options: { onlyStages: ["plan"] },
  });
  assert.match(unanswered.outcome, /^halt: web-research ended without writing web-research\.md/, describeRun(unanswered));
  assert.deepEqual(recordedEvents(unanswered), []);
  const resumed = await runDevpipe({
    ...resumeOf(unanswered, undefined, { onlyStages: ["plan"] }),
    stages: { plan: [{ write: { "requirements.md": needsWebRequirements } }, throughResearch.plan], "web-research": webResearchAnswer },
  });
  assert.equal(resumed.outcome, "completed (manual stages)", describeRun(resumed));
  assert.deepEqual(recordedEvents(resumed), ["traverse plan→web-research · edge 1 · run 1"]);
});

test("a NEEDS-WEB cap halt at plan shows plan's open questions and never offers a resume past plan's gate (review 2)", async () => {
  const openLine = "OPEN: inclusive or exclusive bounds?";
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { plan: { write: { "requirements.md": `${needsWebRequirements}${openLine}\n` } }, "web-research": webResearchAnswer },
  });
  assert.match(run.outcome, /^halt: NEEDS-WEB lines remain in requirements\.md/, describeRun(run));
  assert.ok(run.haltText.includes(openLine), `shows the open question:\n${run.haltText}`);
  assert.doesNotMatch(run.haltText, /--from research/);
  assert.ok(
    run.resumeLines.some((line) => line.endsWith("--from plan")),
    run.resumeLines.join("\n"),
  );
});

// specs/0047 requested changes 2: the skip line takes its node from the emitter's forward edge row.
test("a NEEDS-WEB cap halt whose emitter's exit gate passes offers the round skip --from the node after the emitter", async () => {
  const planCapped = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { plan: { write: { "requirements.md": needsWebRequirements } }, "web-research": webResearchAnswer },
  });
  assert.match(planCapped.outcome, /^halt: NEEDS-WEB lines remain in requirements\.md/, describeRun(planCapped));
  const researchCapped = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      plan: throughResearch.plan,
      research: { write: { "research.md": `${researchDocument}\n${webQuestionLine}\n` } },
      "web-research": webResearchAnswer,
    },
  });
  assert.match(researchCapped.outcome, /^halt: NEEDS-WEB lines remain in research\.md/, describeRun(researchCapped));
  for (const [run, emitterNode, nodeAfterEmitter] of [
    [planCapped, "plan", "research"],
    [researchCapped, "research", "solution"],
  ]) {
    assert.ok(
      run.haltText.includes(`To skip the round instead, resolve these lines by hand and resume --from ${nodeAfterEmitter}.`),
      `${emitterNode} offers the skip --from ${nodeAfterEmitter}:\n${run.haltText}`,
    );
    assert.doesNotMatch(run.haltText, /exit gate holds them/);
    assert.ok(
      run.resumeLines.some((line) => line.endsWith(`--from ${emitterNode}`)),
      run.resumeLines.join("\n"),
    );
  }
});

test("stall and cap halts that resume implement name the implement model in force, escalated or not (review 3)", async () => {
  const stalled = await runDevpipe({ checkoutDirectory: committedCheckout(validationConfig(failsIdentically)) });
  assert.deepEqual(stalled.implementModels, [sonnetModelIdentifier, opusModelIdentifier], describeRun(stalled));
  assert.match(stalled.haltText, /unchanged/);
  const validateCapped = await runDevpipe({ checkoutDirectory: committedCheckout(validationConfig(failsEveryTime)) });
  assert.match(validateCapped.outcome, /^halt: validation still failing/, describeRun(validateCapped));
  const reviewCapped = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: { ...throughResearch, review: requestChangesReview },
  });
  assert.match(reviewCapped.outcome, /^halt: review still requesting changes/, describeRun(reviewCapped));
  for (const [run, retryContext] of [
    [stalled, "validation.md"],
    [validateCapped, "validation.md"],
    [reviewCapped, "review.md"],
  ]) {
    assert.ok(
      run.resumeLines.some(
        (line) =>
          line.includes(`--retry-context ${retryContext}`) &&
          line.includes(`--implement-model ${run.implementModels.at(-1)}`) &&
          line.endsWith("--from implement"),
      ),
      `resumes on ${run.implementModels.at(-1)}:\n${run.resumeLines.join("\n")}`,
    );
  }
});

test("an approved --route-tier survives a start-of-run halt: the printed resume runs at that tier (review 4)", async () => {
  const twoRungs = { classifyTask: async () => rating("trivial"), classifyRequirements: async () => rating("deep") };
  const held = await runDevpipe({ checkoutDirectory: committedCheckout(), options: twoRungs });
  assert.match(held.outcome, /^halt: route tier jump trivial → deep/, describeRun(held));
  writeFileSync(join(held.specDirectory, "edges.md"), malformedEdgeRecord);
  const approved = await runDevpipe({ ...resumeOf(held, "research", { ...twoRungs, approvedRouteTier: "deep" }) });
  assertUnreadableRecordHalt(approved, "--from research");
  writeFileSync(join(held.specDirectory, "edges.md"), "");
  const resumed = await runDevpipe({ ...resumeOf(held, "research", twoRungs) });
  assert.deepEqual(
    resumed.stageNames.slice(0, 2),
    ["research", "solution"],
    `runs at deep, where solution is not skipped:\n${describeRun(resumed)}`,
  );
});

test("an identical validation failure after an implement retry that changed the worktree is no stall (review 5)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(validationConfig(failsIdentically)),
    // The second implement edits a tracked file; the third leaves it as the second did.
    stages: { ...throughResearch, implement: [{}, { write: { "../../app.js": "code, changed by implement\n" } }] },
  });
  assert.deepEqual(run.stageNames, ["plan", "research", "implement", "implement", "implement"], describeRun(run));
  assert.match(run.haltText, /unchanged/, "the retry that changed nothing is the stall");
  assert.deepEqual(recordedEvents(run), ["traverse validate→implement · edge 1 · run 1", "traverse validate→implement · edge 2 · run 2"]);
});

// PR #81 review 6: the fingerprint read the uncommitted diff through git's default 1 MB buffer.
const writesLargeFixture = `writeFileSync("fixture.bin", Buffer.alloc(3 * 1024 * 1024, attempt)); ${failsEveryTime}`;

test("a failed validation that leaves over 1 MB of uncommitted output still loops back to implement (review 6)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout({ ...validationConfig(writesLargeFixture), "fixture.bin": "small\n" }),
  });
  assert.deepEqual(run.stageNames, ["plan", "research", "implement", "implement", "implement"], describeRun(run));
  assert.match(run.outcome, /^halt: validation still failing/, describeRun(run));
  assert.deepEqual(recordedEvents(run).slice(0, 2), [
    "traverse validate→implement · edge 1 · run 1",
    "traverse validate→implement · edge 2 · run 2",
  ]);
});

test("the worktree fingerprint reads a diff over 1 MB, and a git failure yields no fingerprint (review 6)", () => {
  const checkoutDirectory = committedCheckout({ "fixture.bin": "small\n" });
  writeFileSync(join(checkoutDirectory, "fixture.bin"), Buffer.alloc(3 * 1024 * 1024, 1));
  assert.equal(typeof worktreeFingerprint(checkoutDirectory), "string");
  assert.equal(
    worktreeFingerprint(checkoutDirectory),
    worktreeFingerprint(checkoutDirectory),
    "an unchanged worktree keeps its fingerprint",
  );
  assert.equal(worktreeFingerprint(mkdtempSync(join(tmpdir(), "devpipe-not-a-repository-"))), undefined);
});
