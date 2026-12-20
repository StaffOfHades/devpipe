import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const fixturesRoot = fileURLToPath(new URL("../../evals/fixtures", import.meta.url));

// Fixture names nest (tickets/history-log), so a fixture is any folder holding a
// package.json at any depth; node_modules holds manifests that belong to no fixture.
const fixtureManifestPaths = readdirSync(fixturesRoot, { recursive: true, encoding: "utf8" })
  .filter((path) => path.split(/[\\/]/).at(-1) === "package.json" && !path.split(/[\\/]/).includes("node_modules"))
  .map((path) => join(fixturesRoot, path));

// The test script's glob leaves the fixtures' own suites out, and the paid eval checks
// assume a fixture's untouched tests pass: a broken baseline would otherwise show up
// only as failed eval runs.
for (const manifestPath of fixtureManifestPaths) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.scripts?.test === undefined) continue;
  const fixtureFolder = dirname(manifestPath);
  const fixtureName = relative(fixturesRoot, fixtureFolder);
  // Nothing here installs packages — the free suite stays offline — so a fixture that
  // needs any cannot run; the skip keeps its unchecked baseline visible in the report.
  const declaresDependencies = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).length > 0;
  test(
    `eval fixture ${fixtureName} passes its own test script`,
    { skip: declaresDependencies ? "declares dependencies the free suite does not install" : false },
    () => {
      // NODE_TEST_CONTEXT is node:test's parent-to-child signal; inherited, it makes the
      // fixture's runner report to this one instead of printing and setting its exit code.
      const fixtureEnvironment = { ...process.env };
      delete fixtureEnvironment.NODE_TEST_CONTEXT;
      const fixtureRun = spawnSync("npm", ["test"], { cwd: fixtureFolder, env: fixtureEnvironment, encoding: "utf8" });
      assert.equal(fixtureRun.status, 0, `${fixtureRun.stdout}${fixtureRun.stderr}`);
    },
  );
}
