---
type: feature-summary
title: Spec format and tdd files split by concern
description: specFormat.ts becomes five files and tdd.ts five, moved verbatim, so an importer names the concern it needs.
tags: [refactor, modules, spec-format, tdd]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/77"
---

# Spec format and tdd files split by concern

Builds on [Test files grouped by source folder](./0043-test-folder-layout.md).

## Goal

`specification/specFormat.ts` (537 lines) held file names, marker parsing, the lint and the review map; `tdd/tdd.ts` (713 lines) held the path rule, framework detection, markers, the file record and the red check. Step 7, the last of the module split. Written by hand in a Claude Code session: no spec issue, no working spec folder. No behavior change.

## Decisions

DECIDED: every declaration moves verbatim — a line comparison against both old files shows no body line added, changed or lost; only `export` keywords and imports differ.
DECIDED: a constant or helper sits with its owner, not with its first user: `reviewTierOneEntryCap` in `reviewMap.ts` beside the halt condition, `documentLineCount` in `specFormat.ts` beside the line cap, so the halt gate does not import the print-only lint.
DECIDED: the spec format is five files in `src/specification/`: `specFormat.ts` (version, line cap, stamp lines, commit stamp), `specFileNames.ts`, `specMarkers.ts` (marker lines, wrapped-line reading, verdict), `specLint.ts`, `reviewMap.ts`. The folder, not one file, is the format's owner.
DECIDED: `markerWordOpening` and `listItemPattern` sit in `specMarkers.ts` though they were written beside the lint and the review map — the marker parser reads both, and leaving them made the three files import each other.
DECIDED: tdd is five files in `src/tdd/`: `tddPaths.ts`, `testFrameworks.ts`, `tddMarkers.ts`, `tddRecord.ts`, `tddRedCheck.ts`; `tdd.ts` is gone.
DECIDED: `guardrails.ts` and `stages.ts` now import the path rule and the framework type alone, not the red check.
DECIDED: the marker-shape rule in AGENTS.md names `specMarkers.ts` as the parser and `specFormat.ts` as where the version is bumped.

## Accepted costs

- Exports grow from 54 to 61 in the spec format and from 20 to 34 in tdd: names that were private to one file are now visible to the folder. The red check reads twelve marker internals — the two are close, and were split for size, not independence.

## Verification

- 2026-12-18, unit: `npm test` green from an emptied `dist/`, 468 pass, 0 fail; `tsc --noUnusedLocals` reports nothing in the new files; no runtime import cycle in `src/`.

## Untested

- 2026-12-18: no run has executed on this branch — marker reading, the lint, the review-map gate and the red check at implement's entry are untried live from the new files.
