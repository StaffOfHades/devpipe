import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// A Claude CLI stand-in that speaks just enough of the SDK's stream-json protocol for a
// stage session to end in success: it answers every control request, then replies to the
// one user message with a result. A `.mjs` path is run through node by the SDK, so no
// executable bit is needed. Each call is logged with the stage it served — recognised by
// its system prompt — the model, turn cap and both prompts. A call whose system prompt is
// no stage's (a router call) is logged as "router".
export const fakeStageNames = ["plan", "research", "web-research", "solution", "tdd", "implement", "review", "merge-request"];

const promptsDirectory = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts");

function fakeClaudeScriptSource(configPath, callLogPath) {
  return `import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
const config = JSON.parse(readFileSync(${JSON.stringify(configPath)}, "utf8"));
const callLogPath = ${JSON.stringify(callLogPath)};
const argumentValue = (name) => {
  const argument = process.argv.find((candidate) => candidate.startsWith("--" + name + "="));
  return argument === undefined ? null : argument.slice(name.length + 3);
};
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let systemPrompt = "";
createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === "control_request") {
    if (message.request && message.request.subtype === "initialize") {
      const prompt = message.request.systemPrompt;
      systemPrompt = Array.isArray(prompt) ? prompt.join("") : String(prompt ?? "");
    }
    send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    return;
  }
  if (message.type !== "user") return;
  const content = message.message && message.message.content;
  const userPrompt = typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");
  const stageEntry = Object.entries(config.stagePromptHeads).find(([, head]) => systemPrompt.startsWith(head));
  const stageName = stageEntry ? stageEntry[0] : "router";
  const earlierCallsOfStage = readFileSync(callLogPath, "utf8").split("\\n").filter(Boolean)
    .map((logged) => JSON.parse(logged)).filter((logged) => logged.stageName === stageName).length;
  appendFileSync(callLogPath, JSON.stringify({
    stageName,
    model: argumentValue("model"),
    maxTurns: argumentValue("max-turns"),
    disallowedTools: argumentValue("disallowedTools"),
    systemPrompt,
    userPrompt,
  }) + "\\n");
  let behaviour = stageName === "router"
    ? (config.routerAnswer === undefined ? { crash: true } : { result: config.routerAnswer })
    : (config.stages[stageName] ?? {});
  if (Array.isArray(behaviour)) behaviour = behaviour[Math.min(earlierCallsOfStage, behaviour.length - 1)] ?? {};
  if (behaviour.crash) process.exit(1);
  if (behaviour.write) {
    const specsDirectory = join(process.cwd(), "specs");
    const specDirectoryName = readdirSync(specsDirectory).find((entry) => /^\\d{4}-/.test(entry));
    for (const [fileName, fileContent] of Object.entries(behaviour.write)) {
      writeFileSync(join(specsDirectory, specDirectoryName, fileName), fileContent);
    }
  }
  send({ type: "system", subtype: "init", session_id: "fake", model: argumentValue("model") ?? "", tools: [], cwd: process.cwd() });
  send({
    type: "result", subtype: "success", is_error: false, result: behaviour.result ?? "done",
    total_cost_usd: 0.001, num_turns: 1, duration_ms: 1, session_id: "fake", modelUsage: {},
  });
  process.stdout.write("", () => process.exit(0));
});
`;
}

// Installs the fake as DEVPIPE_CLAUDE_BINARY. configure({ stages, routerAnswer }) sets what
// each call does and clears the call log:
// - stages: { <stage>: behaviour | behaviour[] } — an array is per call of that stage, the
//   last entry repeating; a behaviour is { write: { <spec file>: <content> } } and/or
//   { crash: true } (exit 1 before replying, so the run errors there). Default: success,
//   nothing written.
// - routerAnswer: the result text of any router call; absent, a router call crashes.
// Long enough that no two stage prompts share a head; the fake names a session's stage by it.
const stagePromptHeadLength = 160;

export function installFakeStageClaude() {
  const scratchDirectory = mkdtempSync(join(tmpdir(), "devpipe-fake-stage-claude-"));
  const configPath = join(scratchDirectory, "config.json");
  const callLogPath = join(scratchDirectory, "calls.jsonl");
  const scriptPath = join(scratchDirectory, "fake-claude.mjs");
  const stagePromptHeads = Object.fromEntries(
    fakeStageNames.map((stageName) => [
      stageName,
      readFileSync(join(promptsDirectory, `${stageName}.md`), "utf8")
        .trim()
        .slice(0, stagePromptHeadLength),
    ]),
  );
  writeFileSync(scriptPath, fakeClaudeScriptSource(configPath, callLogPath));
  process.env.DEVPIPE_CLAUDE_BINARY = scriptPath;

  const configure = ({ stages = {}, routerAnswer } = {}) => {
    writeFileSync(configPath, JSON.stringify({ stagePromptHeads, stages, routerAnswer }));
    writeFileSync(callLogPath, "");
  };
  const calls = () =>
    readFileSync(callLogPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((loggedCall) => JSON.parse(loggedCall));
  configure();
  return {
    configure,
    calls,
    stageCalls: () => calls().filter((loggedCall) => loggedCall.stageName !== "router"),
    routerCalls: () => calls().filter((loggedCall) => loggedCall.stageName === "router"),
  };
}
