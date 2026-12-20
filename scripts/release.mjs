#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The global `devpipe` (npm link) runs release/dist/index.js. A release is everything
// devpipe reads from its own package at run time — compiled code, prompts, bundled
// skills — copied out of the working tree, so building, testing or switching branches
// in the checkout never changes the installed command; only this script does.
const devpipeRoot = fileURLToPath(new URL("..", import.meta.url));
const releaseCommitFileName = "release-commit";

function gitText(gitArguments) {
  const gitRun = spawnSync("git", gitArguments, { cwd: devpipeRoot, encoding: "utf8" });
  if (gitRun.error) throw new Error(`git could not be run: ${gitRun.error.message}`);
  if (gitRun.status !== 0) throw new Error(`git ${gitArguments.join(" ")} failed: ${gitRun.stderr.trim()}`);
  return gitRun.stdout.trim();
}

function refuseFolderNoReleaseWrote(folder) {
  if (existsSync(folder) && !existsSync(join(folder, releaseCommitFileName))) {
    throw new Error(`${folder} exists and is not a release snapshot (no ${releaseCommitFileName} file); it is left as it is`);
  }
}

export function buildReleaseSnapshot(releaseFolder) {
  const stagingFolder = `${releaseFolder}.next`;
  const previousFolder = `${releaseFolder}.previous`;

  // All three are removed below, the target by the swap: only folders a release wrote.
  // The staging folder gets its stamp first, so one left by an interrupted release passes.
  for (const folder of [releaseFolder, stagingFolder, previousFolder]) refuseFolderNoReleaseWrote(folder);

  // Read before the compile: a source copy without git history fails here, with nothing built.
  // The snapshot sits inside the checkout, where `git rev-parse HEAD` answers with whatever
  // is checked out later; the stamp devpipe writes into specs has to name this commit.
  const releaseCommit = gitText(["rev-parse", "--short", "HEAD"]);

  rmSync(stagingFolder, { recursive: true, force: true });
  mkdirSync(stagingFolder, { recursive: true });
  writeFileSync(join(stagingFolder, releaseCommitFileName), `${releaseCommit}\n`);

  const compileRun = spawnSync(
    process.execPath,
    [join(devpipeRoot, "node_modules", "typescript", "bin", "tsc"), "--outDir", join(stagingFolder, "dist")],
    { cwd: devpipeRoot, stdio: "inherit" },
  );
  if (compileRun.status !== 0) {
    rmSync(stagingFolder, { recursive: true, force: true });
    throw new Error("the compile failed; the installed release is unchanged");
  }

  cpSync(join(devpipeRoot, "prompts"), join(stagingFolder, "prompts"), { recursive: true });
  cpSync(join(devpipeRoot, ".claude", "skills"), join(stagingFolder, ".claude", "skills"), { recursive: true });

  // npm link made the entry file executable once; a freshly compiled one is not.
  chmodSync(join(stagingFolder, "dist", "index.js"), 0o755);

  // Built beside the live folder, so a failed compile leaves the installed command as it
  // was. Two renames, not delete-then-rename: a run in flight reads files from the live
  // path by name (the tdd reporter, the commit stamp), and a recursive delete would leave
  // that path half-empty or missing for as long as the delete takes.
  rmSync(previousFolder, { recursive: true, force: true });
  const liveFolderWasMovedAside = existsSync(releaseFolder);
  if (liveFolderWasMovedAside) renameSync(releaseFolder, previousFolder);
  try {
    renameSync(stagingFolder, releaseFolder);
  } catch (swapError) {
    // Without this the installed command would have no release folder at all.
    if (liveFolderWasMovedAside) renameSync(previousFolder, releaseFolder);
    throw swapError;
  }
  rmSync(previousFolder, { recursive: true, force: true });

  return releaseCommit;
}

function releaseTheCheckout() {
  // A snapshot of uncommitted files would be stamped with a commit that does not hold them,
  // and every spec written by it would name that commit. Untracked files count: one under
  // prompts/ or .claude/skills/ would be copied in.
  const uncommittedChanges = gitText(["status", "--porcelain"]);
  if (uncommittedChanges !== "") {
    throw new Error(`the working tree has uncommitted changes; commit or stash them first\n${uncommittedChanges}`);
  }
  const releaseFolder = join(devpipeRoot, "release");
  const releaseCommit = buildReleaseSnapshot(releaseFolder);
  console.log(`release: ${releaseFolder} built from ${releaseCommit}`);
}

// The target is fixed here and never read from the command line: the swap removes the
// folder it replaces. The repository test imports buildReleaseSnapshot with a folder of its own.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    releaseTheCheckout();
  } catch (releaseError) {
    console.error(`release: ${releaseError.message}`);
    process.exit(1);
  }
}
