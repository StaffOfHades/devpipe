---
type: feature-summary
title: Source folders with an enforced layer order
description: Every source file but the entry and the flag parser lives in one of eleven folders, and a test fails when a folder imports from one above it.
tags: [refactor, modules, layers]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/75"
---

# Source folders with an enforced layer order

Builds on [One runner for standalone stages](./0041-standalone-stage-runner.md).

## Goal

`src/` was a flat list of thirty-odd files whose dependencies only a reader of every import line knew. Step 6 of the module split: files move into folders by what they own, and the direction imports may take is a test. Written by hand in a Claude Code session: no spec issue, no working spec folder. No behavior change intended.

## Decisions

DECIDED: eleven folders, lowest first — `platform`, `specification`, `tdd`, `forge`, `tracker`, `agent`, `stage`, `routing`, `run`, `pipeline`, `commands`; a folder imports from itself and those before it, type imports included. `src/index.ts` and `src/commandLine.ts` stay outside.
DECIDED: `test/layers.test.mjs` reads the import lines under `src/` and fails on an upward import, a folder missing from the order, a third file outside a folder, an import of a file that does not exist, or any import in the flag parser.
DECIDED: `src/forge.ts` and `src/forges/` become `src/forge/`, `src/tracker.ts` and `src/trackers/` become `src/tracker/` — the contract sits beside its implementations.
DECIDED: `stageEffortLevel` moves from the router to `stages.ts` — it is a property of every stage, and it was the one import that made the stage and routing folders depend on each other.
DECIDED: `formatReviewMapReport` joins `specification/reviewMapReport.ts` and `formatStageLintReport` becomes `specification/specLintReport.ts` — `terminal.ts` no longer imports the spec format, so it sits in `platform`.
DECIDED: `worktree.ts` and `runInterruption.ts` are `platform`, not `run` — forge and tracker read the config file name and the interruption rethrow from them, below everything `run` needs.
DECIDED: the four paths resolved from a compiled file's own location (prompts, bundled skills, eval root, the devpipe commit stamp) climb two levels instead of one.
DECIDED: no barrel files; tests import `dist/<folder>/<file>.js`.
DECIDED: the AGENTS.md file map is one line per folder, in layer order, and states the rule.

## Deferred

- Step 7, optional: split `specification/specFormat.ts` (file names, markers, lint, review map) and `tdd/tdd.ts`.
- `devpipe observe`'s command logic stays in `src/index.ts` over `run/observations.ts`.

## Verification

- 2026-12-18, unit: `npm test` green from an emptied `dist/`, four new layer tests; `tsc` clean.
- Not verified live: no run, eval, review or tickets command has executed from the new layout; the eval root and the commit stamp paths are checked by reading only.
