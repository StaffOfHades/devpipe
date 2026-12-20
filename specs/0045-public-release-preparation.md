---
type: feature-summary
title: Public release preparation
description: MIT license, a CI workflow running the unit suite, package metadata, and a README opening written for a first-time reader.
tags: [docs, ci, license, repository]
generated:
  by: claude-code
  at: "2026-12-19T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/80"
---

# Public release preparation

## Goal

The repository goes public as a portfolio piece. It had no license, no CI, no package metadata, and a README that opened with operator detail. Written by hand in a Claude Code session: no spec issue, no working spec folder. No behavior change.

## Decisions

DECIDED: MIT license, copyright the owner.
DECIDED: `.github/workflows/test.yml` runs `npm test` on pushes to master and on pull requests, Node from `.node-version`; it sets a git identity because the suite commits in throwaway repositories. The job has a read-only token that checkout does not persist, and a 15-minute timeout. `devpipe eval` stays out of CI — it costs money and is the owner's call.
DECIDED: the README opens with what devpipe is, a pipeline diagram, the design position, the self-built pull requests, a figures table, a status note and a quick start. The former run walkthrough is kept whole under "How a run flows, in detail", so every sentence `documentedCaps.test.mjs` checks is unchanged.
DECIDED: the status note says personal tool, no npm package, no support promise — the repository is published to be read.
DECIDED: `package.json` gains description, license, author, repository and keywords, and `"private": true` so the status note's "no npm package" cannot be undone by a stray `npm publish`; `.DS_Store` is ignored.
DECIDED: the `test` script runs `node --test "test/**/*.test.mjs"`. The bare form also ran the calculator eval fixture's 11 tests and counted the three helper files, so a fixture shipping a failing test would have turned CI red. The glob skips any other name without a word, so `test/repository/testFileNames.test.mjs` fails on a file under `test/` (helpers aside) not ending `.test.mjs` and on a test-named file under `src/`.
DECIDED: `renderSpecsIndex` writes the index intro with "or by hand for a change made outside a run", so the next run's index refresh keeps the wording; a unit test holds the committed `specs/index.md` to the rendered intro.
DECIDED: the README quick start names both files a target repository must commit — `.claude/settings.json` and `.devpipe.json` with `validationCommands` — and the test frameworks tdd knows; without them a standard run halts at tdd after plan, research and solution are paid for.
DECIDED: the owner's own author and committer email was rewritten to the owner's GitHub noreply address across all history before publication (2026-12-19, every branch force-pushed with a lease). Two other identities were left as they were: `devpipe@localhost`, author and committer of the agent checkpoint commits, and `noreply@github.com`, GitHub's committer on merges made in its interface. Commit hashes before that date differ from the ones recorded then; the four cited in `docs/open-items.md`, the 0034 summary and the `tdd-changes-existing-test` eval task's notes were replaced with the rewritten ones.

## Accepted costs

- `devpipeVersion` hashes in `evals/results.jsonl` written before 2026-12-19 name pre-rewrite commits; they resolve on GitHub only through the old pull request refs. The file is append-only and was not edited.
- The figures in the README table (line counts, test count, eval count, run cost) are hand-written and age; no test checks them.
- Pull request pages opened before the rewrite still show the old commits and their author email.

## Verification

- 2026-12-19, unit: `npm test` green, 456 pass, 0 fail, on the narrowed glob (468 before it, 454 before the two tests the review fixes added).
- 2026-12-19, live: after the rewrite every branch's tree matched its pre-rewrite tree; GitHub resolves the master head commit's author to the owner's account.
- 2026-12-19, live: the workflow ran green on pull request 80 at 72dff53 with `actions/checkout@v7`, `actions/setup-node@v7`, the read-only token and the timeout; no deprecation annotation.

## Untested

- 2026-12-19: the README's mermaid diagram and quick-start commands (`npm link`) were not run on a clean machine.
