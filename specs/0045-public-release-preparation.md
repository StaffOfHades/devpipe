---
type: feature-summary
title: Public release preparation
description: "MIT license, CI running the unit suite, package metadata, a first-reader README; the global command runs a release snapshot (`npm run release`, `post-merge` hook); test script narrowed to `test/**/*.test.mjs`."
tags: [docs, ci, license, repository]
generated:
  by: claude-code
  at: "2026-12-19T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/80"
---

# Public release preparation

## Goal

The repository goes public as a portfolio piece. It had no license, no CI, no package metadata, and a README that opened with operator detail. Written by hand in a Claude Code session: no spec issue, no working spec folder. Two behavior changes: the intro line devpipe writes into every `specs/index.md`, and the global command running a release snapshot.

## Decisions

DECIDED: MIT license, copyright the owner.
DECIDED: `.github/workflows/test.yml` runs `npm test` on pushes to master and on pull requests, Node from `.node-version`; it sets a git identity because the suite commits in throwaway repositories. The job has a read-only token that checkout does not persist, and a 15-minute timeout. `devpipe eval` stays out of CI — it costs money and is the owner's call.
DECIDED: the README opens with what devpipe is, a pipeline diagram, the design position, the self-built pull requests, a figures table, a status note and a quick start. The former run walkthrough is kept whole under "How a run flows, in detail", so every sentence `documentedCaps.test.mjs` checks is unchanged.
DECIDED: the status note says personal tool, no npm package, no support promise — the repository is published to be read.
DECIDED: `package.json` gains description, license, author, repository and keywords, and `"private": true` so the status note's "no npm package" cannot be undone by a stray `npm publish`; `.DS_Store` is ignored.
DECIDED: the `test` script runs `node --test "test/**/*.test.mjs"`. The bare form also collected the calculator eval fixture's tests and the three helper files by accident of naming. The glob skips any other name without a word, so `test/repository/testFileNames.test.mjs` lists the files git tracks or does not ignore and fails on one under `test/` (helpers aside) not ending `.test.mjs`, and on a test-named file anywhere else but `evals/fixtures/`; `evalFixtures.test.mjs` runs the test script of every fixture under `evals/fixtures/`, at any depth, that declares one; a fixture that declares dependencies is reported as skipped, since nothing in the free suite installs them. One file runs with `node --test <file>` after a build — arguments after `npm test --` add to the glob.
DECIDED: `renderSpecsIndex` writes the index intro with "or by hand for a change made outside a run", so the next run's index refresh keeps the wording; `test/repository/specsIndex.test.mjs` holds the whole committed `specs/index.md` to the rendering of the committed summaries.
DECIDED: the global command runs a release snapshot, not the checkout's build. `npm run release` (`scripts/release.mjs`) compiles into the ignored `release/` and copies `prompts/` and `.claude/skills/` beside the code — all three were read live through the npm link, so a build, a test run or a branch switch changed the installed command. `bin` points at `release/dist/index.js`; `release-commit` holds the commit for the `DEVPIPE-COMMIT` stamp, since git inside the checkout names whatever is checked out. The folder is built beside the live one and swapped in by two renames, so the live path is never half-deleted. The target is fixed in the script, never an argument; the script refuses a working tree with uncommitted changes (the stamp would name a commit that does not hold them) and a target, `release.next` or `release.previous` that exists without a `release-commit` file — the staging folder is stamped first, so one an interrupted release left is replaced. `devpipe eval` refuses to run from a release: it measures the checkout.
DECIDED: `.githooks/post-merge` runs `npm run release` when a merge or plain pull moves master (`npm ci` first when `package-lock.json` changed), so the global command follows merged code. It exits before the install on a working tree with uncommitted or untracked files, which the release would refuse: installing first would leave the old snapshot on new dependencies. A native hook, no husky: it is on only where it was copied to `.git/hooks/`, so a reader's clone is untouched — copied, not `core.hooksPath`, which would run the hook files of any checked-out branch.
DECIDED: the 0017 summary no longer names the private repository its live check ran on.
DECIDED: the README quick start names both files a target repository must commit — `.claude/settings.json` and `.devpipe.json` with `validationCommands` — and the test frameworks tdd knows; without them a standard run halts at tdd after plan, research and solution are paid for.
DECIDED: the owner's own author and committer email was rewritten to the owner's GitHub noreply address across all history before publication (2026-12-19, every branch force-pushed with a lease). Two other identities were left as they were: `devpipe@localhost`, author and committer of the agent checkpoint commits, and `noreply@github.com`, GitHub's committer on merges made in its interface. Commit hashes before that date differ from the ones recorded then; the ones cited in `docs/open-items.md` and the `tdd-changes-existing-test` eval task's notes were replaced with the rewritten ones; summaries no longer cite a commit hash.

## Accepted costs

- `devpipeVersion` hashes in `evals/results.jsonl` written before 2026-12-19 name pre-rewrite commits; they resolve on GitHub only through the old pull request refs. The file is append-only and was not edited.
- The figures in the README table (line count, eval count, run cost) are hand-written and age; no test checks them. The test count was dropped for that reason.
- The private repository's name is gone from the current files only. It stays in earlier commits and in issue and pull request text: the change sanitizes for publication, it does not present a clean record — that would be a new repository.
- The new index intro reaches every target repository as a one-line `specs/index.md` diff on its next run. A global install built before this change writes the old intro back here and fails `specsIndex.test.mjs`; the `post-merge` hook releases where it is turned on, a rebase pull or a clone without the hook needs `npm run release` by hand.
- The release loads the Agent SDK from the checkout's `node_modules`: a branch that changes the dependency and installs it reaches the installed command. A run in flight keeps the prompts and code it loaded at start; what it still reads from `release/` by path is `dist/tdd/tddReporter.js` (at the red check) and `release-commit`, so after a release mid-run those two come from the new snapshot. New prompts apply from the next process, so from the next resume.
- The `post-merge` hook's `npm ci` (lockfile changed) empties the checkout's `node_modules` while it runs: a devpipe run in flight without `DEVPIPE_CLAUDE_BINARY` fails its next stage if it spawns the SDK's bundled CLI in that window. The halt is resumable; pull while no run is live.
- A devpipe run on devpipe that changes `renderSpecsIndex` or `summaryIndexEntry` passes validate, then the installed release rewrites `specs/index.md` in the old shape after merge-request and CI fails `specsIndex.test.mjs`; the test's message names the cause.
- A tdd test written inside an eval fixture is never reported to the red check — the glob leaves fixture suites out, and the nested `npm test` runs without the tdd reporter — so such a run halts there. Fixture tests are written by hand.
- `npm test` and `npm run release` need a git checkout: the name guard lists files with `git ls-files`, the release reads its commit stamp from git; both fail in a source archive without `.git`.
- Pull request pages opened before the rewrite still show the old commits and their author email.

## Verification

- 2026-12-19, unit: `npm test` green on the narrowed glob; the name guard was seen failing on `evals/harness.test.mjs` and `src/tdd/foo-test.ts` and ignoring `test/.DS_Store`.
- 2026-12-19, live: after the rewrite every branch's tree matched its pre-rewrite tree; GitHub resolves the master head commit's author to the owner's account.
- 2026-12-19, live: the workflow ran green on pull request 80 with `actions/checkout@v7`, `actions/setup-node@v7`, the read-only token and the timeout; no deprecation annotation.
- 2026-12-19, live: `npm run release` then `npm link` on the owner's machine — the global `devpipe` resolves to `release/dist/index.js`, prints its usage from another folder, and `devpipe eval` refuses with the checkout command. Unit: `releaseSnapshot.test.mjs` builds a snapshot, reads the stamp from its file, and sees a target, `.next` or `.previous` folder without `release-commit` left untouched. Live: `npm run release` refused a working tree with uncommitted changes.
- 2026-12-19, live: the pull of this change's merge fired the `post-merge` hook on master — `npm ci` (the lockfile had changed), then a release stamped with the merge commit. A second link under another Node version still pointed at `dist/index.js` and failed with "permission denied" until `npm link` was run again there.

## Untested

- 2026-12-19: no run has gone through the released command.
- 2026-12-19: the README's mermaid diagram and quick-start commands (`npm link`) were not run on a clean machine.
