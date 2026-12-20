#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The global `devpipe` (npm link) runs release/dist/index.js. A release is everything
// devpipe reads from its own package at run time — compiled code, prompts, bundled
// skills — copied out of the working tree, so building, testing or switching branches
// in the checkout never changes the installed command; only this script does.
const devpipeRoot = fileURLToPath(new URL("..", import.meta.url));
const releaseFolder = resolve(process.argv[2] ?? join(devpipeRoot, "release"));
const stagingFolder = `${releaseFolder}.next`;

function gitText(gitArguments) {
  const gitRun = spawnSync("git", gitArguments, { cwd: devpipeRoot, encoding: "utf8" });
  if (gitRun.status !== 0) throw new Error(`git ${gitArguments.join(" ")} failed: ${gitRun.stderr}`);
  return gitRun.stdout.trim();
}

rmSync(stagingFolder, { recursive: true, force: true });
mkdirSync(stagingFolder, { recursive: true });

const compileRun = spawnSync(
  process.execPath,
  [join(devpipeRoot, "node_modules", "typescript", "bin", "tsc"), "--outDir", join(stagingFolder, "dist")],
  { cwd: devpipeRoot, stdio: "inherit" },
);
if (compileRun.status !== 0) {
  rmSync(stagingFolder, { recursive: true, force: true });
  process.exit(compileRun.status ?? 1);
}

cpSync(join(devpipeRoot, "prompts"), join(stagingFolder, "prompts"), { recursive: true });
cpSync(join(devpipeRoot, ".claude", "skills"), join(stagingFolder, ".claude", "skills"), { recursive: true });

// The snapshot sits inside the checkout, where `git rev-parse HEAD` answers with whatever
// is checked out later; the stamp devpipe writes into specs has to name this commit.
const releaseCommit = gitText(["rev-parse", "--short", "HEAD"]);
writeFileSync(join(stagingFolder, "release-commit"), `${releaseCommit}\n`);

// npm link made the entry file executable once; a freshly compiled one is not.
chmodSync(join(stagingFolder, "dist", "index.js"), 0o755);

// Built beside the live folder and swapped in, so a failed compile leaves the installed
// command as it was.
rmSync(releaseFolder, { recursive: true, force: true });
renameSync(stagingFolder, releaseFolder);

const uncommittedChanges = gitText(["status", "--porcelain"]) !== "";
console.log(`release: ${releaseFolder} built from ${releaseCommit}${uncommittedChanges ? " plus uncommitted changes" : ""}`);
