---
type: feature-summary
title: Test files grouped by source folder
description: Each test file sits under test/ in the folder of the highest source layer it exercises, with repository checks in their own folder.
tags: [refactor, tests, modules]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/76"
---

# Test files grouped by source folder

Builds on [Source folders with an enforced layer order](./0042-source-folder-layout.md).

## Goal

`test/` was a flat list of 54 files beside a source tree that now has folders; which tests cover a folder took reading every import. Written by hand in a Claude Code session: no spec issue, no working spec folder. Renames only: no test added, removed or changed beyond its relative paths.

## Decisions

DECIDED: a test file sits in `test/<folder>/`, the folder of the highest source layer it exercises — 38 of the 54 files import from more than one source folder, so "the file it tests" has no single answer; a fake-CLI run of the pipeline is a `pipeline` test, one of `devpipe cleanup` a `commands` test.
DECIDED: tests stay outside `src/` — they are `.mjs` importing compiled `dist/`, so a test beside its source would still import `../../dist/...`; real co-location means TypeScript tests compiled with the source, a separate decision.
DECIDED: `test/repository/` holds the checks on the repository itself: layer order, documented caps, bundled skills.
DECIDED: `test/commandLine.test.mjs` stays at the top, like `src/commandLine.ts`; `test/helpers/` is unchanged.
DECIDED: no file is split — several span layers (stageGates, tdd, reviewMap) and would be clearer in parts, left for when one is next edited.

## Verification

- 2026-12-18, unit: `npm test` from an emptied `dist/` runs the same 468 tests. Two of three full runs were green; one failed a single Ctrl+C-during-setup test in `test/pipeline/runInterruption.test.mjs`, which passed three times run alone — a timing test under parallel load.
- 2026-12-18, unit: ten alternating full runs each — master 0 failed, this branch 1 failed, the same test. Its setup command slept 5 s against a 5 s exit limit; the sleep is now 30 s, and ten further full runs were green. Ten runs do not prove a one-in-ten failure gone, and the failing assertion was never captured.
