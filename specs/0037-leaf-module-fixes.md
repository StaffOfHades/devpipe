---
type: feature-summary
title: Leaf module fixes before the module split
description: Git calls go through one runner, and four helpers move to the module that owns them so the flag parser, cleanup and observations stop importing upward.
tags: [refactor, modules, imports]
generated:
  by: claude-code
  at: "2026-12-17T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/70"
---

# Leaf module fixes before the module split

Builds on [Constants and types referenced from one definition](./0036-constants-and-types-referenced.md).

## Goal

An architecture review (2026-12-17) found `src/pipeline.ts` holding a fifth of the code, the gate sequence written twice, four `query()` call sites and several imports pointing the wrong way. This is step 1 of seven: the small moves that make the later extractions clean diffs. Written by hand in a Claude Code session: no spec issue, no working spec folder. No behavior change beyond git's stderr on two calls.

## Decisions

DECIDED: `src/git.ts` owns running git — `gitOutput` (trimmed) and `gitRawOutput`; the five private wrappers in cleanup, review, specRepository, worktree and tdd and ten bare calls use it.
DECIDED: tdd keeps a local wrapper over `gitRawOutput` — it alone needs `core.quotePath=false` and untrimmed output.
DECIDED: three git calls keep their own `execFileSync` — the checkpoint hook's add and commit (stderr reaches the terminal today), the observations blame (16 MB buffer), the leftovers patch (written as bytes).
DECIDED: five git calls keep the runner they already share — the remote URL and push in `src/publish.ts` (injected `run`, faked in tests), the `devpipe.forge` config read and write in `src/forge.ts` and the remote URL in `src/forges/forgeCommand.ts` (`runForgeCommand`).
DECIDED: `parseMergeRequestNumber` lives in `src/forge.ts` — cleanup no longer imports the standalone review to read a merge request URL.
DECIDED: `checkpointCommitSubject` and `stageNameOfCheckpointCommit` live in `src/specRepository.ts`, beside the commits they name — observations no longer imports the hooks module.
DECIDED: `takeChoiceFlag(arguments, flagName, choices)` replaces `takeEvalKindFlag` and `takeRouteTierFlag` — the caller passes the list, so `src/commandLine.ts` imports nothing; it used to pull the eval harness and with it the pipeline.
DECIDED: `src/pipeline.ts` no longer re-exports the marker readers — evals and review import `reviewVerdict` from `src/specFormat.ts`.
DECIDED: `devpipe ticket-note` builds its spec folder path with `specDirectoryPath` instead of spelling `specs`.

## Deferred

- `StageRunResult` stays in `src/pipeline.ts`, so pipeline and interactive still import each other by type; it moves with the agent session seam (step 2), its real owner.
- Steps 2 to 7: one `query()` seam, one gate table for both loops, `src/pipeline.ts` split into folders, a shared standalone-stage runner, the folder layout with a layer test, and the optional specFormat and tdd splits.

## Verification

- 2026-12-17, unit: `npm test` green, 462 pass, 0 fail.
- Changed and not exercised by a test: `git rev-parse` for the base commit and the publish branch name now capture stderr, so a failure's text arrives in the thrown error only.
- Not verified live: no run has executed on this branch.
