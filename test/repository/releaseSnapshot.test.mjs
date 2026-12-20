import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const devpipeRoot = fileURLToPath(new URL("../..", import.meta.url));

// The global command runs from the release folder alone: whatever devpipe resolves
// against its own package root has to be in the snapshot, or the installed command
// reads the working tree again.
test("a release holds the compiled code, prompts, bundled skills and the commit it was built from", async () => {
  const releaseFolder = join(mkdtempSync(join(tmpdir(), "devpipe-release-test-")), "release");
  const releaseRun = spawnSync(process.execPath, [join(devpipeRoot, "scripts", "release.mjs"), releaseFolder], { encoding: "utf8" });
  assert.equal(releaseRun.status, 0, `${releaseRun.stdout}${releaseRun.stderr}`);

  accessSync(join(releaseFolder, "dist", "index.js"), constants.X_OK);
  assert.deepEqual(readdirSync(join(releaseFolder, "prompts")).sort(), readdirSync(join(devpipeRoot, "prompts")).sort());
  assert.deepEqual(readdirSync(join(releaseFolder, ".claude", "skills")).sort(), readdirSync(join(devpipeRoot, ".claude", "skills")).sort());
  assert.equal(existsSync(`${releaseFolder}.next`), false);

  // Rewritten to a value no checkout has, to show the stamp comes from the file and not
  // from git: the real snapshot sits inside the checkout, where git would answer.
  assert.match(readFileSync(join(releaseFolder, "release-commit"), "utf8"), /^[0-9a-f]{7,}\n$/);
  writeFileSync(join(releaseFolder, "release-commit"), "0123abc\n");
  const { devpipeCommit } = await import(pathToFileURL(join(releaseFolder, "dist", "specification", "specFormat.js")).href);
  assert.equal(devpipeCommit(), "0123abc");
});
