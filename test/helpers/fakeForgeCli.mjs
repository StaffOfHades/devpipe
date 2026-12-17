// Fake gh, glab and curl for the forge contract tests. A call is answered by the first response
// whose key opens the call's space-joined arguments; a call with no response exits 1, as the
// real tools do for "no such thing". Every call is logged with its arguments and stdin.
// Importing this module does nothing: node --test collects it as a file with no tests.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const helperModuleUrl = import.meta.url;

export function installFakeForgeClis(responsesByCliName) {
  const binDirectory = mkdtempSync(join(tmpdir(), "devpipe-fake-forge-"));
  const responsesPath = join(binDirectory, "responses.json");
  const callLogPath = join(binDirectory, "calls.jsonl");
  writeFileSync(responsesPath, JSON.stringify(responsesByCliName));
  for (const cliName of ["gh", "glab", "curl"]) {
    writeFileSync(
      join(binDirectory, cliName),
      `#!${process.execPath}\nimport { runFakeForgeCli } from ${JSON.stringify(helperModuleUrl)};\n` +
        `runFakeForgeCli(${JSON.stringify(cliName)}, process.argv.slice(2));\n`,
      { mode: 0o755 },
    );
  }
  const savedEnvironment = { PATH: process.env.PATH, FAKE_FORGE_RESPONSES: process.env.FAKE_FORGE_RESPONSES, FAKE_FORGE_CALL_LOG: process.env.FAKE_FORGE_CALL_LOG };
  Object.assign(process.env, { PATH: `${binDirectory}:${process.env.PATH}`, FAKE_FORGE_RESPONSES: responsesPath, FAKE_FORGE_CALL_LOG: callLogPath });
  return {
    calls() {
      if (!existsSync(callLogPath)) return [];
      return readFileSync(callLogPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
    restore() {
      for (const [name, value] of Object.entries(savedEnvironment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
}

export function runFakeForgeCli(cliName, cliArguments) {
  const standardInput = readFileSync(0, "utf8");
  appendFileSync(process.env.FAKE_FORGE_CALL_LOG, `${JSON.stringify({ cliName, cliArguments, standardInput })}\n`);
  const responses = JSON.parse(readFileSync(process.env.FAKE_FORGE_RESPONSES, "utf8"))[cliName] ?? {};
  const joinedArguments = cliArguments.join(" ");
  const responseKey = Object.keys(responses).find((key) => joinedArguments.startsWith(key) || joinedArguments.endsWith(key));
  if (responseKey === undefined) process.exit(1);
  const response = responses[responseKey];
  process.stdout.write(typeof response === "string" ? response : JSON.stringify(response));
}
