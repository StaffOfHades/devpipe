import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const fixturesRoot = fileURLToPath(new URL("../../evals/fixtures", import.meta.url));
const fixturesWithTestScript = readdirSync(fixturesRoot).filter((fixtureName) => existsSync(join(fixturesRoot, fixtureName, "package.json")));

// The test script's glob leaves the fixtures' own suites out, and the paid eval checks
// assume a fixture's untouched tests pass: a broken baseline would otherwise show up
// only as failed eval runs.
for (const fixtureName of fixturesWithTestScript) {
  test(`eval fixture ${fixtureName} passes its own test script`, () => {
    // NODE_TEST_CONTEXT is node:test's parent-to-child signal; inherited, it makes the
    // fixture's runner report to this one instead of printing and setting its exit code.
    const fixtureEnvironment = { ...process.env };
    delete fixtureEnvironment.NODE_TEST_CONTEXT;
    const fixtureRun = spawnSync("npm", ["test"], { cwd: join(fixturesRoot, fixtureName), env: fixtureEnvironment, encoding: "utf8" });
    assert.equal(fixtureRun.status, 0, `${fixtureRun.stdout}${fixtureRun.stderr}`);
  });
}
