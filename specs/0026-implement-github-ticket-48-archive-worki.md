---
type: feature-summary
title: Publish-time archive of working specs
description: The spec folder is archived when a merge request publishes and cleanup refreshes that archive, so removing a run worktree no longer destroys its specs.
tags: [archive, cleanup, publish, specs, durability]
generated:
  by: devpipe/merge-request
  at: "2026-11-29T06:32:28.106Z"
sources:
  - "#48"
---

# Publish-time archive of working specs

## Goal

Working specs lived only in the run worktree until `devpipe cleanup`, so any other removal destroyed them (0022's notes were lost on 2026-11-26 to `gh pr merge --delete-branch`). Publishing now copies the spec folder with its git history to `~/.devpipe/archive/<repo>-<hash>/NNNN-slug/`; cleanup refreshes that copy before removing the worktree. Extends [Run cleanup with spec-folder archive](./0019-run-cleanup.md) and [Local working specs, committed summary](./0017-local-working-specs.md). Full requirements: issue #48.

## Decisions

DECIDED: the archive copy is plain code in the publish path, never a prompt instruction — it is an outward durability guarantee (principle 4).

DECIDED: one archive writer, `archiveSpecFolder` in `src/specRepository.ts`, serves publish and cleanup, so the replace rule is identical at both sites.

DECIDED: refresh replaces rather than overlays — a file deleted from the spec folder is deleted from the archive.

DECIDED: the archive is written only while the run worktree exists; once cleanup removes the worktree, the archive is never rewritten (numbering-and-format invariant).

DECIDED: a publish-time archive failure warns and the run still completes — the push and MR already happened, and cleanup retries the archive.

DECIDED: worktree runs only; `--no-worktree` runs neither archive nor print the end-of-run message.

DECIDED: `--stages ... merge-request` archives too, because the trigger is publishing, not the full pipeline path.

DECIDED: publish writes no `cleanup.md`; cleanup stays its only writer, so the publish archive is a draft and the refreshed archive with `cleanup.md` is the final record.

DECIDED: when the spec folder is gone, cleanup reads `publish.md` from the archive for the published check and MR URL, so an interrupted cleanup can finish.

DECIDED: cleanup with no run worktree exits 1 with a nothing-to-do line; all-kept exits 0; a named run with no worktree still errors.

DECIDED: the spec-authoring skill's committed-summary paragraph describes the draft and final archive; its regression eval is exempt because it describes code timing and changes no stage output.

## Chosen solution

Status-quo: extend existing patterns, no new module or dependency. `archiveSpecFolder` collects human edits, copies into a dot-prefixed staging sibling, renames any existing archive aside, renames staging in, then deletes the old copy. Dot-prefixed names never match the spec-number pattern, so leftovers cannot shift numbering. `runPipeline` computes the archive path once from the checkout root and passes it to both publish call sites.

Rejected: a new archive module that derives the checkout root from the worktree (a behavior change outside the ticket); an inline remove-then-copy (a failed republish would delete the last good archive).

## Deferred and follow-ups

- The archive key hashes the directory the run starts in. A run started from a subdirectory archives under another hash, and cleanup must run from the checkout root. Pre-existing cwd keying, unchanged.
- An archive failure prints the failure line but no keep-the-branch hint. Whether the hint should name the spec folder in place of the archive is unsettled.
- The publish record authorizes worktree removal whenever the spec folder is missing, not only after an interrupted cleanup. Accepted for now; revisit.
- Eval runs that reach merge-request in a worktree archive under the real `~/.devpipe`, since evals set no `DEVPIPE_HOME`.
- No test that a republish failing mid-copy keeps the previous archive. Next-number counting holds by construction but is not asserted.
- The AGENTS.md file-map line for `src/specRepository.ts` does not mention the archive copy.

## Verification

Unit suite: `npm test` 247 pass, 0 fail (2026-11-29). Tests cover the publish archive on pushed and push-skipped paths, republish with a removed file, cleanup refresh replacing a stale file and adding `cleanup.md`, interrupted-cleanup reuse, dry-run and kept runs writing nothing, exit codes on a spawned built CLI, the end-of-run message, and numbering with a staging leftover.

Untested live: the publish-time archive has not run in a real pipeline; `--delete-branch` recovery from the archive and an interrupted cleanup are unexercised.
