import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeStageClaude } from "../helpers/fakeStageClaude.mjs";
import { captureConsoleLines } from "../helpers/fakeTrackerCli.mjs";

// specs/0032: a second router call rates requirements.md once plan's gate passes; its tier
// sets every node after plan. Both router calls are replaced through RunPipelineOptions
// (`classifyTask`, `classifyRequirements`); stage sessions reach a fake Claude CLI that ends
// each one in success, so ordering, resume, skips and records run at zero tokens. The model
// table separates tiers at plan and solution (sonnet on standard, opus on deep) and at
// implement and review (sonnet on trivial, opus above).
process.env.DEVPIPE_HOME = mkdtempSync(join(tmpdir(), "devpipe-home-"));
process.env.DEVPIPE_OBSERVATIONS_LOG = join(mkdtempSync(join(tmpdir(), "devpipe-observations-")), "observations.jsonl");
delete process.env.MILVUS_ADDRESS;
const fakeClaude = installFakeStageClaude();

const pipelineModulePath = "../../dist/pipeline/runPipeline.js";
const specRepositoryModulePath = "../../dist/specification/specRepository.js";
const routerInputModulePath = "../../dist/routing/routerInput.js";
const routerModulePath = "../../dist/routing/router.js";
const claudeCliModulePath = "../../dist/agent/claudeCli.js";
const runInterruptionModulePath = "../../dist/platform/runInterruption.js";
// Imported after the environment above is set, like every dist module here.
const { haikuModelIdentifier, sonnetModelIdentifier, opusModelIdentifier } = await import(routerModulePath);
const routerRequirementsPromptPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts", "router-requirements.md");

const taskText = "Add a clamp function constraining a number to an inclusive range.";
const requirementsHead =
  "# 0001 — Add clamp\n\n## Acceptance criteria\n\n1. clamp(value, low, high) bounds value to [low, high].\n\n## Open questions\n\n";
const openRequirements = `${requirementsHead}OPEN: Inclusive bounds?\n`;
const resolvedRequirements = `${requirementsHead}OPEN: Inclusive bounds?\nDECIDED: inclusive — owner.\n`;
const needsWebRequirements = `${requirementsHead}NEEDS-WEB: Does Math.min coerce strings?\n`;
const researchDocument = "# Research\n\n- src/calculator.js holds every function.\n";
const decidedSolution = "# Solution\n\nDECIDED: solution status-quo — one function.\n";
// What a first pass alone writes, before 0032 and after it (solution: today's format).
const firstOnlyRecord = (tier) =>
  `COMPLEXITY: ${tier}\nGiven context level: 1\nJudged context level: unreported\nContext sufficiency: unreported\n`;

// Fresh standard and deep runs stop at tdd's entry halt (the checkout has no validationCommands);
// trivial runs skip solution and tdd and stop at review, whose fake writes no review.md.
const throughSolution = {
  plan: { write: { "requirements.md": resolvedRequirements } },
  research: { write: { "research.md": researchDocument } },
  solution: { write: { "solution.md": decidedSolution } },
};
const tddEntryHaltPattern = /^halt: tdd needs validationCommands/;
const reviewHaltPattern = /^halt: review ended without writing review\.md/;

const firstRating = (complexityTier) => ({
  complexityTier,
  costUsd: 0.0011,
  durationMs: 3,
  selfReport: { judgedContextLevel: 1, contextSufficiency: "enough", contextWhy: "the task sentence suffices" },
});
const secondRating = (complexityTier) => ({
  complexityTier,
  costUsd: 0.0021,
  durationMs: 4,
  selfReport: { judgedContextLevel: 3, contextSufficiency: "enough", contextWhy: "the requirements name every file" },
});

function git(directory, ...gitArguments) {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

function committedCheckout(files = {}) {
  const checkoutDirectory = mkdtempSync(join(tmpdir(), "devpipe-second-route-"));
  git(checkoutDirectory, "init", "-q", "-b", "main");
  git(checkoutDirectory, "config", "user.name", "devpipe-test");
  git(checkoutDirectory, "config", "user.email", "devpipe-test@example.com");
  writeFileSync(join(checkoutDirectory, "app.js"), "code\n");
  for (const [relativePath, content] of Object.entries(files)) writeFileSync(join(checkoutDirectory, relativePath), content);
  git(checkoutDirectory, "add", "-A");
  git(checkoutDirectory, "commit", "-q", "-m", "base");
  return checkoutDirectory;
}

// Records each call with the stage sessions that ran before it, so a test sees where in the
// run the rating happened. An answer may be a function, to throw.
function recordingClassifier(answer) {
  const calls = [];
  const classify = async (routerInput, workingDirectory) => {
    calls.push({ routerInput, workingDirectory, stageCallsBefore: fakeClaude.stageCalls().map((call) => call.stageName) });
    return typeof answer === "function" ? answer(routerInput) : answer;
  };
  return { classify, calls };
}

async function runDevpipe({
  checkoutDirectory,
  resumeSpecDirectoryName,
  startNode,
  firstTier = "deep",
  secondAnswer = secondRating("standard"),
  injectSecondClassifier = true,
  stages = throughSolution,
  routerAnswer,
  options = {},
}) {
  fakeClaude.configure({ stages, routerAnswer });
  const firstClassifier = recordingClassifier(firstRating(firstTier));
  const secondClassifier = recordingClassifier(secondAnswer);
  const runLogPath = join(mkdtempSync(join(tmpdir(), "devpipe-second-route-log-")), "runs.jsonl");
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
          classifyTask: firstClassifier.classify,
          ...(injectSecondClassifier ? { classifyRequirements: secondClassifier.classify } : {}),
          ...options,
        }),
      };
    } catch (error) {
      settled = { error };
    }
  });
  const specsDirectory = join(checkoutDirectory, "specs");
  const specDirectoryName =
    resumeSpecDirectoryName ??
    (existsSync(specsDirectory) ? readdirSync(specsDirectory).find((entry) => /^\d{4}-/.test(entry)) : undefined);
  const specDirectory = specDirectoryName ? join(specsDirectory, specDirectoryName) : undefined;
  const complexityPath = specDirectory ? join(specDirectory, "complexity.md") : undefined;
  const runLogLines = existsSync(runLogPath)
    ? readFileSync(runLogPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  return {
    checkoutDirectory,
    settled,
    consoleLines: capturedLines.flatMap((line) => line.split("\n")),
    firstCalls: firstClassifier.calls,
    secondCalls: secondClassifier.calls,
    stageCalls: fakeClaude.stageCalls(),
    routerCalls: fakeClaude.routerCalls(),
    specDirectoryName,
    specDirectory,
    complexityRecord: complexityPath && existsSync(complexityPath) ? readFileSync(complexityPath, "utf8") : "",
    runLogLine: runLogLines.at(-1),
    outcome: runLogLines.at(-1)?.outcome ?? `no run-log line; ${settled.error?.message ?? "settled"}`,
  };
}

const stageNames = (run) => run.stageCalls.map((call) => call.stageName);
const stageModels = (run, stageName) => run.stageCalls.filter((call) => call.stageName === stageName).map((call) => call.model);
const resumeLines = (run) => run.consoleLines.filter((line) => line.includes("devpipe") && line.includes("--spec "));
const describeRun = (run) => `${run.outcome}\n${run.consoleLines.join("\n")}`;

// A spec folder as a plan OPEN halt leaves it — complexity.md holding the first rating alone,
// written by code — then the named files written as code writes them (committed).
async function firstRatedFolder({ firstTier = "deep", checkoutFiles, files = { "requirements.md": resolvedRequirements } } = {}) {
  const checkoutDirectory = committedCheckout(checkoutFiles);
  const halted = await runDevpipe({ checkoutDirectory, firstTier, stages: { plan: { write: { "requirements.md": openRequirements } } } });
  assert.match(halted.outcome, /^halt: open questions in requirements\.md/, describeRun(halted));
  const { writeSpecFile } = await import(specRepositoryModulePath);
  for (const [fileName, fileContent] of Object.entries(files)) writeSpecFile(halted.specDirectory, fileName, fileContent);
  return { checkoutDirectory, specDirectoryName: halted.specDirectoryName, specDirectory: halted.specDirectory };
}

// A two-rung jump: the run halted before research with the second rating held.
async function heldFolder() {
  const checkoutDirectory = committedCheckout();
  const held = await runDevpipe({ checkoutDirectory, firstTier: "deep", secondAnswer: secondRating("trivial") });
  return { held, checkoutDirectory, specDirectoryName: held.specDirectoryName };
}

let oneRungDowngradePromise;
const oneRungDowngradeRun = () =>
  (oneRungDowngradePromise ??= runDevpipe({
    checkoutDirectory: committedCheckout(),
    firstTier: "deep",
    secondAnswer: secondRating("standard"),
  }));

test("the first pass rates the task text before plan; the second rates once, after plan's gate and before research (AC1, AC2)", async () => {
  const run = await oneRungDowngradeRun();
  assert.equal(run.firstCalls.length, 1, describeRun(run));
  assert.deepEqual(run.firstCalls[0].stageCallsBefore, [], "the first pass runs before plan");
  const { renderRouterPrompt } = await import(routerInputModulePath);
  assert.equal(renderRouterPrompt(run.firstCalls[0].routerInput), `Task: ${taskText}`, "level-1 input unchanged");
  assert.equal(run.secondCalls.length, 1, "one second rating per run");
  assert.deepEqual(run.secondCalls[0].stageCallsBefore, ["plan"]);
  assert.deepEqual(stageNames(run), ["plan", "research", "solution"]);
  assert.match(run.outcome, tddEntryHaltPattern);
});

test("the first tier sets plan's model; the second sets research's and solution's (AC1, AC7)", async () => {
  const run = await oneRungDowngradeRun();
  assert.deepEqual(stageModels(run, "plan"), [opusModelIdentifier], describeRun(run));
  assert.deepEqual(stageModels(run, "research"), [sonnetModelIdentifier]);
  assert.deepEqual(stageModels(run, "solution"), [sonnetModelIdentifier], "standard's solution model, not deep's");
});

test("complexity.md puts the effective second tier on line 1, then the second rating's block, then the first's (AC10)", async () => {
  const run = await oneRungDowngradeRun();
  const record = run.complexityRecord;
  assert.match(record, /^COMPLEXITY: standard\n/, record);
  const { parseComplexityTier } = await import(routerModulePath);
  assert.equal(parseComplexityTier(record), "standard", "every code reader sees the second tier");
  const secondRatingIndex = record.search(/^Second rating: standard — applied$/m);
  const firstRatingIndex = record.search(/^First rating: deep$/m);
  assert.ok(secondRatingIndex > 0 && firstRatingIndex > secondRatingIndex, record);
  const secondBlock = record.slice(secondRatingIndex, firstRatingIndex);
  const firstBlock = record.slice(firstRatingIndex);
  assert.match(secondBlock, /^Given context level: 3$/m);
  assert.match(secondBlock, /^Rated file: requirements\.md$/m);
  assert.match(secondBlock, /^Judged context level: 3 — the requirements name every file$/m);
  assert.match(secondBlock, /^Context sufficiency: enough$/m);
  assert.match(firstBlock, /^Given context level: 1$/m);
  assert.match(firstBlock, /^Judged context level: 1 — the task sentence suffices$/m);
  assert.doesNotMatch(firstBlock, /^Rated file:/m, "a level-1 rating read no file");
});

test("the console prints one route line per pass, the second naming itself, tier, cost and first tier; the end report names both tiers (AC15)", async () => {
  const run = await oneRungDowngradeRun();
  assert.equal(run.consoleLines.filter((line) => /^route: deep \(router \$0\.0011/.test(line)).length, 1, describeRun(run));
  assert.equal(
    run.consoleLines.filter((line) => /^route \(second pass, requirements\.md\): standard\b.*\$0\.0021.*first deep/.test(line)).length,
    1,
  );
  assert.ok(run.consoleLines.some((line) => /^route: tier standard \(first deep\); escalations: none$/.test(line)));
});

test("the run log keeps the first rating in routing, adds requirementsRouting and a route-requirements entry, and logs the effective tier (AC16)", async () => {
  const { runLogLine } = await oneRungDowngradeRun();
  assert.ok(runLogLine, "one run-log line");
  assert.equal(runLogLine.schemaVersion, 1);
  assert.equal(runLogLine.complexityTier, "standard");
  assert.equal(runLogLine.routing.complexityTier, "deep");
  assert.equal(runLogLine.routing.source, "routed");
  assert.equal(runLogLine.routing.givenContextLevel, 1);
  assert.deepEqual(runLogLine.requirementsRouting, {
    complexityTier: "standard",
    source: "routed",
    givenContextLevel: 3,
    ratedFileName: "requirements.md",
    judgedContextLevel: 3,
    contextSufficiency: "enough",
    contextWhy: "the requirements name every file",
  });
  const stageEntryNames = runLogLine.stages.map((stageEntry) => stageEntry.stageName);
  assert.deepEqual(stageEntryNames, ["route", "plan", "route-requirements", "research", "solution"]);
  const secondEntry = runLogLine.stages[2];
  assert.equal(secondEntry.modelIdentifier, haikuModelIdentifier);
  assert.equal(secondEntry.costUsd, 0.0021);
});

test("the second pass waits for plan's NEEDS-WEB round: plan, web-research, plan, then the rating (AC2)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    stages: {
      ...throughSolution,
      plan: [{ write: { "requirements.md": needsWebRequirements } }, { write: { "requirements.md": resolvedRequirements } }],
      "web-research": { write: { "web-research.md": "# Web research\n\nMath.min coerces with Number().\n" } },
    },
  });
  assert.equal(run.secondCalls.length, 1, describeRun(run));
  assert.deepEqual(run.secondCalls[0].stageCallsBefore, ["plan", "web-research", "plan"]);
  assert.deepEqual(stageNames(run), ["plan", "web-research", "plan", "research", "solution"]);
});

test("a plan OPEN halt makes no second call; resumed --from research it rates first, and an upgrade from trivial runs solution and tdd (AC2, AC3, AC6a, AC8)", async () => {
  const checkoutDirectory = committedCheckout();
  const halted = await runDevpipe({
    checkoutDirectory,
    firstTier: "trivial",
    stages: { plan: { write: { "requirements.md": openRequirements } } },
  });
  assert.match(halted.outcome, /^halt: open questions in requirements\.md/, describeRun(halted));
  assert.equal(halted.secondCalls.length, 0, "no rating while OPEN: lines stand");
  assert.doesNotMatch(halted.complexityRecord, /Second rating:/);

  writeFileSync(join(halted.specDirectory, "requirements.md"), resolvedRequirements);
  const resumed = await runDevpipe({
    checkoutDirectory,
    resumeSpecDirectoryName: halted.specDirectoryName,
    startNode: "research",
    firstTier: "trivial",
    secondAnswer: secondRating("standard"),
  });
  assert.equal(resumed.firstCalls.length, 0, "the first rating is recorded");
  assert.equal(resumed.secondCalls.length, 1, describeRun(resumed));
  assert.deepEqual(resumed.secondCalls[0].stageCallsBefore, []);
  const { renderRouterPrompt } = await import(routerInputModulePath);
  assert.ok(renderRouterPrompt(resumed.secondCalls[0].routerInput).includes(resolvedRequirements), "rates the answered requirements.md");
  assert.deepEqual(stageNames(resumed), ["research", "solution"], "one rung up applies without asking");
  assert.match(resumed.outcome, tddEntryHaltPattern, "tdd is no longer skipped");
  assert.match(resumed.complexityRecord, /^COMPLEXITY: standard\n/);
});

test("a resume --from solution on a folder holding only a first rating rates requirements.md before solution (AC3a)", async () => {
  const folder = await firstRatedFolder({
    files: {
      "requirements.md": resolvedRequirements,
      "research.md": researchDocument,
      "solution.md": decidedSolution,
      "complexity.md": firstOnlyRecord("deep"),
    },
  });
  const resumed = await runDevpipe({ ...folder, resumeSpecDirectoryName: folder.specDirectoryName, startNode: "solution" });
  assert.equal(resumed.firstCalls.length, 0, describeRun(resumed));
  assert.equal(resumed.secondCalls.length, 1);
  assert.deepEqual(resumed.secondCalls[0].stageCallsBefore, []);
  assert.deepEqual(stageModels(resumed, "solution"), [sonnetModelIdentifier]);
  assert.match(resumed.complexityRecord, /^COMPLEXITY: standard\n/);
});

test("a resume on a folder without requirements.md keeps the first rating and makes no second call (AC3a)", async () => {
  const checkoutDirectory = committedCheckout();
  const crashed = await runDevpipe({ checkoutDirectory, firstTier: "deep", stages: { plan: { crash: true } } });
  assert.ok(crashed.specDirectory && !existsSync(join(crashed.specDirectory, "requirements.md")), describeRun(crashed));
  const resumed = await runDevpipe({ checkoutDirectory, resumeSpecDirectoryName: crashed.specDirectoryName, startNode: "research" });
  assert.equal(resumed.secondCalls.length, 0, describeRun(resumed));
  assert.deepEqual(stageModels(resumed, "solution"), [opusModelIdentifier], "deep, the first tier");
  assert.equal(resumed.firstCalls.length, 0);
  assert.equal(crashed.firstCalls.length, 1);
});

test("a one-rung downgrade to trivial skips solution with the status-quo stub and tdd; implement and review run on trivial's models (AC7, AC8)", async () => {
  const run = await runDevpipe({ checkoutDirectory: committedCheckout(), firstTier: "standard", secondAnswer: secondRating("trivial") });
  assert.deepEqual(stageNames(run), ["plan", "research", "implement", "review"], describeRun(run));
  assert.match(readFileSync(join(run.specDirectory, "solution.md"), "utf8"), /DECIDED: solution status-quo/);
  assert.deepEqual(stageModels(run, "implement"), [sonnetModelIdentifier]);
  assert.deepEqual(stageModels(run, "review"), [sonnetModelIdentifier]);
  assert.match(run.outcome, reviewHaltPattern);
});

test("--implement-model overrides implement's model over the second tier, and the rest follow the second tier (AC9)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    firstTier: "standard",
    secondAnswer: secondRating("trivial"),
    options: { implementModelOverride: opusModelIdentifier },
  });
  assert.deepEqual(stageModels(run, "implement"), [opusModelIdentifier], describeRun(run));
  assert.deepEqual(stageModels(run, "review"), [sonnetModelIdentifier]);
});

test("implement's escalation ladder starts at the second tier's model (AC7)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout({ ".devpipe.json": JSON.stringify({ validationCommands: ["exit 1"] }) }),
    firstTier: "standard",
    secondAnswer: secondRating("trivial"),
  });
  // `exit 1` fails the same way every time, so the second failure halts as a stall (specs/0046 AC8).
  assert.deepEqual(stageModels(run, "implement"), [sonnetModelIdentifier, opusModelIdentifier], describeRun(run));
  assert.equal(run.runLogLine.escalations[0], `implement ${sonnetModelIdentifier} → ${opusModelIdentifier} (validation retry 1)`);
});

test("a two-rung downgrade halts before research naming both tiers, with approve and keep commands, and holds line 1 at the first tier (AC6a, AC16)", async () => {
  const { held } = await heldFolder();
  assert.match(held.outcome, /^halt: route tier jump deep → trivial/, describeRun(held));
  assert.deepEqual(stageNames(held), ["plan"]);
  const commands = resumeLines(held);
  for (const tier of ["trivial", "deep"]) {
    assert.ok(
      commands.some((line) => line.includes(`--route-tier ${tier}`) && line.includes("--from research")),
      `a resume command with --route-tier ${tier}:\n${commands.join("\n")}`,
    );
  }
  assert.match(held.complexityRecord, /^COMPLEXITY: deep\n/);
  assert.match(held.complexityRecord, /^Second rating: trivial — held: two rungs from deep$/m);
  assert.equal(held.runLogLine.complexityTier, "deep", "nothing applied while held");
  assert.equal(held.runLogLine.requirementsRouting.complexityTier, "trivial");
});

test("a two-rung upgrade halts too (AC6a)", async () => {
  const run = await runDevpipe({ checkoutDirectory: committedCheckout(), firstTier: "trivial", secondAnswer: secondRating("deep") });
  assert.match(run.outcome, /^halt: route tier jump trivial → deep/, describeRun(run));
  assert.deepEqual(stageNames(run), ["plan"]);
});

test("resuming a held halt unchanged keeps the first tier and makes no router call (AC6a)", async () => {
  const { checkoutDirectory, specDirectoryName } = await heldFolder();
  const resumed = await runDevpipe({ checkoutDirectory, resumeSpecDirectoryName: specDirectoryName, startNode: "research" });
  assert.equal(resumed.firstCalls.length + resumed.secondCalls.length, 0, describeRun(resumed));
  assert.deepEqual(stageModels(resumed, "solution"), [opusModelIdentifier]);
  assert.match(resumed.outcome, tddEntryHaltPattern);
});

test("--route-tier approves the held tier: line 1 rewritten, approval recorded, no router call, not threaded into later resume commands (AC6a)", async () => {
  const { checkoutDirectory, specDirectoryName } = await heldFolder();
  const approved = await runDevpipe({
    checkoutDirectory,
    resumeSpecDirectoryName: specDirectoryName,
    startNode: "research",
    options: { approvedRouteTier: "trivial" },
  });
  assert.equal(approved.firstCalls.length + approved.secondCalls.length, 0, describeRun(approved));
  assert.deepEqual(stageNames(approved), ["research", "implement", "review"]);
  assert.match(approved.complexityRecord, /^COMPLEXITY: trivial\n/);
  assert.match(approved.complexityRecord, /^Approved tier: trivial \(--route-tier\)$/m);
  assert.match(approved.outcome, reviewHaltPattern);
  const commands = resumeLines(approved);
  assert.ok(commands.length > 0, describeRun(approved));
  for (const command of commands) assert.doesNotMatch(command, /--route-tier/);
});

test("--route-tier without a held second rating stops the run with an error naming why, before any model call (AC6a)", async () => {
  const folder = await firstRatedFolder();
  const refused = await runDevpipe({
    ...folder,
    resumeSpecDirectoryName: folder.specDirectoryName,
    startNode: "research",
    options: { approvedRouteTier: "trivial" },
  });
  assert.ok(refused.settled.error, describeRun(refused));
  assert.match(refused.settled.error.message, /--route-tier/);
  assert.match(refused.settled.error.message, /held/);
  assert.match(refused.outcome, /^error: /);
  assert.deepEqual(stageNames(refused), []);
  assert.equal(refused.secondCalls.length, 0);
});

test("a pinned tier skips both passes and complexity.md says pinned; a resume of that folder without the pin still makes no call (AC11)", async () => {
  const checkoutDirectory = committedCheckout();
  const pinned = await runDevpipe({
    checkoutDirectory,
    stages: { plan: { write: { "requirements.md": openRequirements } } },
    options: { pinnedComplexityTier: "standard" },
  });
  assert.equal(pinned.firstCalls.length + pinned.secondCalls.length, 0, describeRun(pinned));
  assert.match(pinned.complexityRecord, /^COMPLEXITY: standard\n/);
  assert.match(pinned.complexityRecord, /^Source: pinned$/m);

  writeFileSync(join(pinned.specDirectory, "requirements.md"), resolvedRequirements);
  const resumed = await runDevpipe({ checkoutDirectory, resumeSpecDirectoryName: pinned.specDirectoryName, startNode: "research" });
  assert.equal(resumed.firstCalls.length + resumed.secondCalls.length, 0, describeRun(resumed));
  assert.deepEqual(stageModels(resumed, "solution"), [sonnetModelIdentifier]);
});

test("an uncommitted hand edit of a first-only complexity.md binds: its tier runs the rest and no router call happens (AC12)", async () => {
  const folder = await firstRatedFolder({
    files: { "requirements.md": resolvedRequirements, "research.md": researchDocument, "solution.md": decidedSolution },
  });
  const complexityPath = join(folder.specDirectory, "complexity.md");
  writeFileSync(complexityPath, readFileSync(complexityPath, "utf8").replace(/^COMPLEXITY: deep$/m, "COMPLEXITY: trivial"));
  const resumed = await runDevpipe({ ...folder, resumeSpecDirectoryName: folder.specDirectoryName, startNode: "solution" });
  assert.equal(resumed.firstCalls.length + resumed.secondCalls.length, 0, describeRun(resumed));
  assert.deepEqual(stageNames(resumed), ["implement", "review"], "trivial skips solution and tdd");
});

test("a hand edit of complexity.md made while plan runs binds in the same run: its tier sets the later stages and a console line says so (AC12)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    firstTier: "deep",
    stages: { ...throughSolution, plan: { write: { "requirements.md": resolvedRequirements, "complexity.md": "COMPLEXITY: standard\n" } } },
  });
  assert.equal(run.secondCalls.length, 0, describeRun(run));
  assert.deepEqual(stageModels(run, "plan"), [opusModelIdentifier], "plan ran on the first tier, before the edit");
  assert.deepEqual(stageModels(run, "solution"), [sonnetModelIdentifier], "the edited tier, standard");
  assert.ok(
    run.consoleLines.some((line) => /^route: standard binds — complexity\.md was edited by hand/.test(line)),
    describeRun(run),
  );
  assert.equal(run.runLogLine.complexityTier, "standard");
});

test("a committed human edit that keeps the tier still binds: no second call (AC12)", async () => {
  const folder = await firstRatedFolder({ files: { "requirements.md": resolvedRequirements, "research.md": researchDocument } });
  const complexityPath = join(folder.specDirectory, "complexity.md");
  writeFileSync(complexityPath, `${readFileSync(complexityPath, "utf8")}Kept deep by hand: the parser rework is cross-cutting.\n`);
  git(
    folder.specDirectory,
    "-c",
    "user.name=human",
    "-c",
    "user.email=human@example.com",
    "commit",
    "-q",
    "-am",
    "human: edit complexity.md",
  );
  const resumed = await runDevpipe({ ...folder, resumeSpecDirectoryName: folder.specDirectoryName, startNode: "research" });
  assert.equal(resumed.secondCalls.length, 0, describeRun(resumed));
  assert.deepEqual(stageModels(resumed, "solution"), [opusModelIdentifier]);
});

test("a resume whose complexity.md already holds a second rating makes no router call and runs on it (AC13)", async () => {
  const checkoutDirectory = committedCheckout();
  const rated = await runDevpipe({ checkoutDirectory, firstTier: "deep", secondAnswer: secondRating("standard") });
  assert.match(rated.outcome, tddEntryHaltPattern, describeRun(rated));
  const resumed = await runDevpipe({ checkoutDirectory, resumeSpecDirectoryName: rated.specDirectoryName, startNode: "solution" });
  assert.equal(resumed.firstCalls.length + resumed.secondCalls.length, 0, describeRun(resumed));
  assert.deepEqual(stageModels(resumed, "solution"), [sonnetModelIdentifier]);
  assert.equal(resumed.complexityRecord, rated.complexityRecord, "the record is not rewritten");
});

test("deleting complexity.md and resuming re-rates both passes (AC14)", async () => {
  const checkoutDirectory = committedCheckout();
  const rated = await runDevpipe({ checkoutDirectory, firstTier: "deep", secondAnswer: secondRating("standard") });
  assert.match(rated.outcome, tddEntryHaltPattern, describeRun(rated));
  rmSync(join(rated.specDirectory, "complexity.md"));
  const resumed = await runDevpipe({
    checkoutDirectory,
    resumeSpecDirectoryName: rated.specDirectoryName,
    startNode: "solution",
    firstTier: "standard",
    secondAnswer: secondRating("standard"),
  });
  assert.equal(resumed.firstCalls.length, 1, describeRun(resumed));
  assert.equal(resumed.secondCalls.length, 1);
  assert.match(resumed.complexityRecord, /^Second rating: standard — applied$/m);
  assert.match(resumed.complexityRecord, /^First rating: standard$/m);
});

test("--stages with plan and a later stage rates twice: the second pass after plan's gate sets the later stages' tier (AC3b)", async () => {
  const run = await runDevpipe({ checkoutDirectory: committedCheckout(), options: { onlyStages: ["plan", "research", "solution"] } });
  assert.equal(run.secondCalls.length, 1, describeRun(run));
  assert.deepEqual(run.secondCalls[0].stageCallsBefore, ["plan"]);
  assert.deepEqual(stageModels(run, "solution"), [sonnetModelIdentifier]);
  assert.equal(run.outcome, "completed (manual stages)");
});

test("a two-rung jump in a --stages run halts after plan with approve and keep commands that resume the listed stages after plan (AC3b, AC6a)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    firstTier: "deep",
    secondAnswer: secondRating("trivial"),
    options: { onlyStages: ["plan", "research", "solution"] },
  });
  assert.match(run.outcome, /^halt: route tier jump deep → trivial/, describeRun(run));
  assert.deepEqual(stageNames(run), ["plan"]);
  const commands = resumeLines(run);
  for (const tier of ["trivial", "deep"]) {
    assert.ok(
      commands.some((line) => line.includes(`--route-tier ${tier}`) && /--stages research,solution$/.test(line)),
      `a --stages resume command with --route-tier ${tier}:\n${commands.join("\n")}`,
    );
  }
  assert.match(run.complexityRecord, /^COMPLEXITY: deep\n/);
});

test("--stages with plan alone, or without plan, rates once (AC3b)", async () => {
  const planOnly = await runDevpipe({ checkoutDirectory: committedCheckout(), options: { onlyStages: ["plan"] } });
  assert.equal(planOnly.firstCalls.length, 1, describeRun(planOnly));
  assert.equal(planOnly.secondCalls.length, 0);
  assert.equal(planOnly.outcome, "completed (manual stages)");

  const folder = await firstRatedFolder({ files: { "requirements.md": resolvedRequirements } });
  const laterStages = await runDevpipe({
    ...folder,
    resumeSpecDirectoryName: folder.specDirectoryName,
    options: { onlyStages: ["research", "solution"] },
  });
  assert.equal(laterStages.secondCalls.length, 0, describeRun(laterStages));
  assert.deepEqual(stageModels(laterStages, "solution"), [opusModelIdentifier], "the first tier, deep");
});

test("a usage limit on the second call halts with a --from research resume and logs a route-requirements entry (AC17)", async () => {
  const { UsageLimitReachedError } = await import(claudeCliModulePath);
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    secondAnswer: () => {
      throw new UsageLimitReachedError("route-requirements", haikuModelIdentifier, undefined, 0.0004);
    },
  });
  assert.ok(run.settled.result, describeRun(run));
  assert.equal(run.outcome, "halt: usage limit reached during route-requirements");
  assert.ok(
    resumeLines(run).some((line) => /--from research$/.test(line)),
    describeRun(run),
  );
  assert.deepEqual(stageNames(run), ["plan"]);
  const limitEntries = run.runLogLine.stages.filter((stageEntry) => stageEntry.stageName === "route-requirements");
  assert.deepEqual(
    limitEntries.map((stageEntry) => stageEntry.costUsd),
    [0.0004],
  );
});

test("a usage limit on the second call of a --stages run resumes the listed stages after plan (AC3b, AC17)", async () => {
  const { UsageLimitReachedError } = await import(claudeCliModulePath);
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    options: { onlyStages: ["plan", "research", "solution"] },
    secondAnswer: () => {
      throw new UsageLimitReachedError("route-requirements", haikuModelIdentifier, undefined, 0);
    },
  });
  assert.equal(run.outcome, "halt: usage limit reached during route-requirements", describeRun(run));
  assert.ok(
    resumeLines(run).some((line) => /--stages research,solution$/.test(line)),
    describeRun(run),
  );
});

test("an interrupt during the second call logs the run as interrupted during route-requirements (AC17)", async () => {
  const { RunInterruptedError } = await import(runInterruptionModulePath);
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    secondAnswer: () => {
      throw new RunInterruptedError("SIGINT");
    },
  });
  assert.equal(run.settled.error?.name, "RunInterruptedError", describeRun(run));
  assert.equal(run.outcome, "error: interrupted by SIGINT during route-requirements");
  assert.deepEqual(stageNames(run), ["plan"]);
});

test("an unparseable second answer halts --from research with no fallback tier (AC17a)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    secondAnswer: { complexityTier: null, costUsd: 0.0009, durationMs: 2 },
  });
  assert.ok(run.settled.result, describeRun(run));
  assert.match(run.outcome, /^halt: /);
  assert.doesNotMatch(run.outcome, /route tier jump/);
  assert.ok(
    resumeLines(run).some((line) => /--from research$/.test(line)),
    describeRun(run),
  );
  assert.deepEqual(stageNames(run), ["plan"]);
  assert.doesNotMatch(run.complexityRecord, /Second rating:/);
  const secondEntries = run.runLogLine.stages.filter((stageEntry) => stageEntry.stageName === "route-requirements");
  assert.deepEqual(
    secondEntries.map((stageEntry) => stageEntry.costUsd),
    [0.0009],
    "the paid call is logged",
  );
});

test("a failed second call halts --from research naming the error, instead of erroring the run (AC17a)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    secondAnswer: () => {
      throw new Error("router transport broke");
    },
  });
  assert.ok(run.settled.result, describeRun(run));
  assert.match(run.outcome, /^halt: .*router transport broke/);
  assert.ok(
    resumeLines(run).some((line) => /--from research$/.test(line)),
    describeRun(run),
  );
  assert.deepEqual(stageNames(run), ["plan"]);
});

const fakeSecondAnswer = "COMPLEXITY: standard\nCONTEXT-LEVEL: 3 — the requirements name every file\nCONTEXT-SUFFICIENCY: enough";

test("the real second call is one tool-less two-turn Haiku call on prompts/router-requirements.md, rating requirements.md beside the labelled first tier (AC4, AC5)", async () => {
  const run = await runDevpipe({ checkoutDirectory: committedCheckout(), injectSecondClassifier: false, routerAnswer: fakeSecondAnswer });
  assert.equal(run.routerCalls.length, 1, describeRun(run));
  const [routerCall] = run.routerCalls;
  assert.equal(routerCall.model, haikuModelIdentifier);
  assert.equal(routerCall.maxTurns, "2");
  assert.equal(routerCall.disallowedTools, "*");
  assert.equal(routerCall.systemPrompt, readFileSync(routerRequirementsPromptPath, "utf8").trim());
  assert.match(routerCall.userPrompt, /^First rating: deep$/m);
  assert.match(routerCall.userPrompt, /^Requirements:$/m);
  assert.ok(routerCall.userPrompt.includes(resolvedRequirements), "requirements.md verbatim");
  assert.doesNotMatch(routerCall.userPrompt, /^Task:/m, "no task line: the second pass rates the requirements");
  assert.deepEqual(stageModels(run, "solution"), [sonnetModelIdentifier]);
  assert.equal(run.runLogLine.requirementsRouting.judgedContextLevel, 3);
  const secondEntry = run.runLogLine.stages.find((stageEntry) => stageEntry.stageName === "route-requirements");
  assert.equal(secondEntry?.modelIdentifier, haikuModelIdentifier);
});

test("a real second answer without a COMPLEXITY line halts through the strict reader, never the standard fallback (AC17a)", async () => {
  const run = await runDevpipe({
    checkoutDirectory: committedCheckout(),
    injectSecondClassifier: false,
    routerAnswer: "Probably standard, the requirements are small.",
  });
  assert.equal(run.routerCalls.length, 1, describeRun(run));
  assert.match(run.outcome, /^halt: /);
  assert.ok(
    resumeLines(run).some((line) => /--from research$/.test(line)),
    describeRun(run),
  );
  assert.deepEqual(stageNames(run), ["plan"]);
});
