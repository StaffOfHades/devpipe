import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));

function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(devpipeRoot, join(entry.parentPath, entry.name)).split(sep).join("/"));
}

// The test script runs one glob, test/**/*.test.mjs; a test under any other name or
// folder would never run and leave npm test, CI and the validate gate green.
test("every test file is one the test script's glob runs", () => {
  const unrunUnderTest = filesUnder(join(devpipeRoot, "test")).filter((path) => !path.startsWith("test/helpers/") && !path.endsWith(".test.mjs"));
  const testNamedUnderSource = filesUnder(join(devpipeRoot, "src")).filter((path) => /[._](test|spec)\.[a-z]+$/.test(path));
  assert.deepEqual([...unrunUnderTest, ...testNamedUnderSource], []);
});
