import assert from "node:assert/strict";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildReleaseSnapshot } from "../../scripts/release.mjs";

const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));

// The global command runs from the release folder alone: whatever devpipe resolves
// against its own package root has to be in the snapshot, or the installed command
// reads the working tree again.
test("a release holds the compiled code, prompts, bundled skills and the commit it was built from", async (testContext) => {
  const temporaryFolder = mkdtempSync(join(tmpdir(), "devpipe-release-test-"));
  testContext.after(() => rmSync(temporaryFolder, { recursive: true, force: true }));
  // The compiled files are imported from here, outside devpipe's package: without this
  // a CommonJS package.json above the temporary folder would decide how they load.
  writeFileSync(join(temporaryFolder, "package.json"), '{"type":"module"}\n');
  const releaseFolder = join(temporaryFolder, "release");
  buildReleaseSnapshot(releaseFolder);

  accessSync(join(releaseFolder, "dist", "index.js"), constants.X_OK);
  assert.deepEqual(readdirSync(join(releaseFolder, "prompts")).sort(), readdirSync(join(devpipeRoot, "prompts")).sort());
  assert.deepEqual(
    readdirSync(join(releaseFolder, ".claude", "skills")).sort(),
    readdirSync(join(devpipeRoot, ".claude", "skills")).sort(),
  );
  assert.equal(existsSync(`${releaseFolder}.next`), false);
  assert.equal(existsSync(`${releaseFolder}.previous`), false);
  // Source maps are built only by `npm run test:coverage` (scripts/coverage.mjs), into dist/.
  const coverageLeftovers = readdirSync(releaseFolder, { recursive: true }).filter(
    (relativePath) => relativePath.endsWith(".map") || /(^|[\\/])coverage([\\/]|$)/i.test(relativePath),
  );
  assert.deepEqual(coverageLeftovers, []);

  // Rewritten to a value no checkout has, to show the stamp comes from the file and not
  // from git: the real snapshot sits inside the checkout, where git would answer.
  assert.match(readFileSync(join(releaseFolder, "release-commit"), "utf8"), /^[0-9a-f]{7,}\n$/);
  writeFileSync(join(releaseFolder, "release-commit"), "0123abc\n");
  const { devpipeCommit } = await import(pathToFileURL(join(releaseFolder, "dist", "specification", "specFormat.js")).href);
  assert.equal(devpipeCommit(), "0123abc");

  writeFileSync(join(releaseFolder, "release-commit"), "\n");
  assert.equal(devpipeCommit(), "unknown");
});

test("a release refuses to replace a folder that is not a release snapshot", (testContext) => {
  const temporaryFolder = mkdtempSync(join(tmpdir(), "devpipe-release-test-"));
  testContext.after(() => rmSync(temporaryFolder, { recursive: true, force: true }));
  const foreignFolder = join(temporaryFolder, "release");
  mkdirSync(foreignFolder);
  writeFileSync(join(foreignFolder, "kept.txt"), "kept\n");

  assert.throws(() => buildReleaseSnapshot(foreignFolder), /is not a release snapshot/);
  assert.equal(readFileSync(join(foreignFolder, "kept.txt"), "utf8"), "kept\n");
  assert.equal(existsSync(`${foreignFolder}.next`), false);
});

for (const siblingSuffix of [".next", ".previous"]) {
  test(`a release refuses to remove a ${siblingSuffix} folder that no release wrote`, (testContext) => {
    const temporaryFolder = mkdtempSync(join(tmpdir(), "devpipe-release-test-"));
    testContext.after(() => rmSync(temporaryFolder, { recursive: true, force: true }));
    const releaseFolder = join(temporaryFolder, "release");
    const foreignSibling = `${releaseFolder}${siblingSuffix}`;
    mkdirSync(foreignSibling);
    writeFileSync(join(foreignSibling, "kept.txt"), "kept\n");

    assert.throws(() => buildReleaseSnapshot(releaseFolder), /is not a release snapshot/);
    assert.equal(readFileSync(join(foreignSibling, "kept.txt"), "utf8"), "kept\n");
    assert.equal(existsSync(releaseFolder), false);
  });
}

test("a release replaces a staging folder an interrupted release left", (testContext) => {
  const temporaryFolder = mkdtempSync(join(tmpdir(), "devpipe-release-test-"));
  testContext.after(() => rmSync(temporaryFolder, { recursive: true, force: true }));
  const releaseFolder = join(temporaryFolder, "release");
  mkdirSync(`${releaseFolder}.next`);
  writeFileSync(join(`${releaseFolder}.next`, "release-commit"), "0123abc\n");
  writeFileSync(join(`${releaseFolder}.next`, "leftover.txt"), "leftover\n");

  buildReleaseSnapshot(releaseFolder);
  assert.equal(existsSync(join(releaseFolder, "leftover.txt")), false);
  assert.equal(existsSync(`${releaseFolder}.next`), false);
});
