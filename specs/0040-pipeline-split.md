---
type: feature-summary
title: Pipeline file split into folders
description: src/pipeline.ts becomes fourteen files under src/pipeline/ and one under src/routing/, moved verbatim, with no file importing the run loop but the CLI entry and the eval harness.
tags: [refactor, pipeline, modules]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/73"
---

# Pipeline file split into folders

Builds on [One gate table for both loops](./0039-node-gate-table.md).

## Goal

`src/pipeline.ts` held 2,092 lines and every concern of a run; review, tickets and the tests imported the whole run loop to reach one helper. Step 4 of the module split: the file is cut along its existing declarations. Written by hand in a Claude Code session: no spec issue, no working spec folder. No behavior change.

## Decisions

DECIDED: every declaration moves verbatim — a line-by-line comparison against the old file shows no body line added, changed or lost; the only edits are `export` on the names now crossing a file boundary, and imports.
DECIDED: `src/pipeline/` holds `runPipeline.ts` (options and the transition loop, 613 lines) and one file per concern: `nodes.ts`, `gates.ts`, `reviewGate.ts`, `validation.ts`, `agentNode.ts`, `manualStages.ts`, `runStart.ts`, `stagePrompt.ts`, `baseCommit.ts`, `tierSkip.ts`, `ticketSummaryStep.ts`, `publishStep.ts`, `halt.ts`.
DECIDED: the two routing passes (`resolveComplexityTier`, `resolveRequirementsTier` and their record helpers) go to `src/routing/tierResolution.ts`, which imports nothing from `src/pipeline/` — `devpipe tickets` and `devpipe review` route without loading the run loop.
DECIDED: `readSpecArtifact` moves to `src/specRepository.ts`, beside `writeSpecFile` — routing and six pipeline files read spec files through it, and leaving it in a pipeline file made routing import upward.
DECIDED: `tddBaseCommitSha` sits in `baseCommit.ts`, not with the tdd prompt context that also reads it — the other way round made the two files import each other.
DECIDED: no barrel file — importers name the file that owns the symbol; tests import `dist/pipeline/<file>.js` or `dist/routing/tierResolution.js`.
DECIDED: the transition loop itself is not split further here — cutting inside `runPipeline` is a logic change, not a move.

## Deferred

- `src/review.ts` imports `reviewMapChangedPaths` and `reviewMapReport` from `src/pipeline/reviewGate.ts`: a standalone command reaching into the pipeline folder, to settle with step 5's shared standalone-stage runner.
- `src/router.ts` and `src/routerInput.ts` join `src/routing/` in step 6, with the rest of the folder layout and the layer test.
- Steps 5 to 7: shared standalone-stage runner, folder layout with a layer test, optional specFormat and tdd splits.

## Verification

- 2026-12-18, unit: `npm test` green from an emptied `dist/`, 464 pass, 0 fail; `tsc --noUnusedLocals` reports nothing in the new files; no runtime import cycle in `src/`.
- Not verified live: no run has executed on this branch.
