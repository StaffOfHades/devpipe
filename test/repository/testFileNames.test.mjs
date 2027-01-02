import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gitRawOutput } from "../../dist/platform/git.js";

const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));

// Tracked files plus untracked ones git does not ignore: a new test counts before its first
// commit, and working-tree junk (.DS_Store, editor swap files) never does. A file deleted
// but not yet staged is still listed, hence the existence filter.
function repositoryFiles() {
  return gitRawOutput(devpipeRoot, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
    .split("\0")
    .filter((path) => path !== "" && existsSync(join(devpipeRoot, path)));
}

// What bare `node --test` collects (a file in a test folder, test.js, test-*.js, and names
// ending .test / -test / _test, in every JavaScript and TypeScript extension), plus the
// .spec names other runners use.
const looksLikeTestFile = (path) =>
  /(^|\/)test\/.+\.[cm]?[jt]s$/.test(path) ||
  /(^|\/)([^/]*[._-])?(test|spec)\.[cm]?[jt]s$/.test(path) ||
  /(^|\/)test-[^/]+\.[cm]?[jt]s$/.test(path);

const runByTestScript = (path) => path.startsWith("test/") && path.endsWith(".test.mjs");

// The test script runs one glob, test/**/*.test.mjs; a test under any other name or
// folder would never run and leave npm test, CI and the validate gate green. The eval
// fixtures are target repositories with suites of their own (evalFixtures.test.mjs).
test("every test file is one the test script's glob runs", () => {
  const unrunFiles = repositoryFiles().filter(
    (path) =>
      !path.startsWith("test/helpers/") &&
      !path.startsWith("evals/fixtures/") &&
      !runByTestScript(path) &&
      (path.startsWith("test/") || looksLikeTestFile(path)),
  );
  assert.deepEqual(
    unrunFiles,
    [],
    "npm test runs only test/**/*.test.mjs: rename each listed file to end .test.mjs under test/, or move a helper or test double to test/helpers/",
  );
});
