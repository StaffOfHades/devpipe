---
type: feature-summary
title: Two races behind flaky CI — harvest after Ctrl+C, archive copy during git maintenance
description: "A stage killed by Ctrl+C no longer harvests its observations when the child's death is read before devpipe's own signal, and spec repositories turn off git's background maintenance so the archive copy cannot lose a lock file mid-copy."
tags: [signals, observations, archive, cleanup, tests]
generated:
  by: claude-code
  at: "2026-12-28T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/92"
---

# Two races behind flaky CI — harvest after Ctrl+C, archive copy during git maintenance

## Goal

The two unit failures CI showed on PR #91's last commit (attempts 1 and 2 of run 52358898317, third attempt green) each have a cause and a fix. Both were races in `src/`, not in the tests, and neither came from that PR.

## Decisions

DECIDED: `runAgentNode` awaits `letPendingSignalArrive()` in its catch, before the harvest in `finally`. Ctrl+C reaches the process group, so the stage's child dies as devpipe's signal arrives; when the child's death was read first the stage ended as a plain error and harvested, against the 2026-12-01 rule that a signal harvests nothing. The await gives the signal listener its turn and it exits the run. Same call `ticketSummaryStep.ts` and `runPipeline.ts` already make.
DECIDED: every working spec repository carries `maintenance.auto=false` in its own config, set by `ensureSpecRepository` (new and adopted) and by `archiveSpecFolder` before it commits human edits. On git 2.56 a commit returns while its detached `git maintenance run --auto` still holds a lock file in `.git/objects`; `cpSync` lists the lock, finds it gone and throws ENOENT naming the destination's `.git/objects`. Repository config over a `-c` flag on devpipe's commits: the checkpoint hook and a stage's own `git commit` are covered too. A spec repository holds a few small files and never needs maintenance.
DECIDED: the setting is written with `git config --file <spec folder>/.git/config` (review, PR #92): a plain `git config` in a folder whose `.git` is not a valid repository walks up and would turn maintenance off in the project repository.
DECIDED: the archive copy also skips `*.lock` files under the spec folder's `.git` (review, PR #92) — only there: a `yarn.lock` or `Gemfile.lock` set aside under `stage-leftovers/` is spec content and is archived. The setting stops devpipe's own commits from starting maintenance; the filter covers any other git process at work in the spec repository during the copy, and a lock never belongs in an archive.
DECIDED: writing the setting is best-effort (review, PR #92): a stale `config.lock` or a `.git` that is a gitfile makes the write fail, and that must not stop a resume or a cleanup — the copy's filter still stands.
DECIDED: the setting travels with the archive copy; archives written before this change are left as they are (never rewritten).
DECIDED: the standalone stage's harvest (`standaloneStage.ts`) is unchanged — its working folder has no later stage to pick a line up, so harvesting on an interrupt loses nothing.

## What changed

- `src/pipeline/agentNode.ts` — the await in the catch.
- `src/specification/specRepository.ts` — `disableBackgroundMaintenance`, called from `ensureSpecRepository` and `archiveSpecFolder`; the copy's filter for `.git/**/*.lock`.
- `test/pipeline/observationsHarvestWiring.test.mjs` — one test that stops devpipe (SIGSTOP) while Ctrl+C lands on the group and continues it 300 ms later, the order the race needs; exit code 130, no harvest.
- `test/specification/specRepository.test.mjs` — four tests: the setting on a new repository, restored on resume and at archive time, with a traced commit (stderr) that starts no `git maintenance run` and one that does once the setting is unset; a spec folder with an empty `.git` leaves the project config alone; git's lock file is left out of the archive and a set-aside `yarn.lock` is kept; a repository with a stale `config.lock` still resumes and archives.

## Verification

- 2026-12-28, reproduced: the stopped-devpipe test failed 12 of 12 before the fix with CI's assertion and passes with it; without the stop the old code passed 12 of 12, 72 of 72 under CPU load, and 40 of 40 in a Linux container.
- 2026-12-28, reproduced: a lock file created and removed in a loop inside `.git/objects` made `cpSync` fail 375 times in 3000 with CI's message. On git 2.56.1 (Alpine edge, Node 24.19) a lock was still there after `git commit` returned in 364 of 600 commits, and a copy straight after the commit failed 1 time in 1500; 0 in 1500 with `maintenance.auto=false`. On git 2.54 (macOS) the lock was never seen (0 of 400).
- 2026-12-28, unit: the new tests fail with the source changes stashed and pass with them; `npm run test:coverage` green, 565 tests, also after the filter was scoped to `.git`; 566 on 2026-12-30 with the write made best-effort. The first version of the traced-commit check read stdout and could not fail (review, PR #92); it now reads stderr and has a positive control.
- 2026-12-28, reproduced through `archiveSpecFolder` itself: with a lock file churning in the spec repository, 289 of 2000 archive copies failed before the filter and 0 of 2000 with it (rerun with the scoped filter: 0 of 2000).
- 2026-12-28, Linux: the three affected test files (harvest wiring, spec repository, cleanup refresh) passed 8 of 8 runs in a container on git 2.56.1 and Node 24.19, the runner's versions, and 5 of 5 after the review fixes.

## Untested

- 2026-12-28: the archive path was not run at volume against git 2.56's real maintenance — the rate there is too low to show a difference; the evidence is the churned-lock run above, the standalone reproduction and the traced commits.
- 2026-12-28: no real Ctrl+C in a live stage session was tried; the fake stage CLI stands in, as for every interrupt test (`docs/open-items.md`, Signals and run start).
- 2026-12-28: whether the runner's load made both races show on one commit is unknown; the runner had git 2.56.1 for at least the 29 green runs before.
