---
type: feature-summary
title: Constants and types referenced from one definition
description: Caps, file names, model identifiers and string unions are defined once and imported by code and tests, and a test checks the documents that restate a cap.
tags: [constants, types, tests, refactor]
generated:
  by: claude-code
  at: "2026-12-17T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/67"
---

# Constants and types referenced from one definition

Builds on [Spec document line cap raised to 160](./0035-spec-line-cap-160.md).

## Goal

Raising the line cap in 0035 meant editing five test files by hand: tests restated the cap as 160, 161, 165 and 167 instead of reading it. The same held for the ticket caps, the summary limit, model identifiers and file names. Written by hand in a Claude Code session: no spec issue, no working spec folder, merged through a pull request. No behavior change beyond one error message.

## Decisions

DECIDED: spec folder file names live in `src/specFormat.ts` as one constant each (`requirementsFileName`, `reviewFileName` …) — it already owns the format; `issueExtrasFileName`, `ticketSummaryFileName`, `tddPlanFileName`, `taskFileName` and `baseCommitFileName` moved there.
DECIDED: stage prompt prose keeps file names as text — prompts stay byte-identical, and `prompts/*.md` cannot import a constant either.
DECIDED: model identifiers are four constants in `src/router.ts`; the model table, the escalation ladder, the router and the ticket summary read them.
DECIDED: string unions derive from one list — `StageName` from `stageNames`, `ComplexityTier`, `EvalKind`, `ForgeName`; `TrackerType`, `PipelineNodeName`, `MergeRequestState` and the eval tier source are built from those rather than restated.
DECIDED: `ReviewVerdict`, `SpecMarker` and `SuiteResult` name unions that were spelled inline; the model table is `Record<StageName, …>`, so a stage without a row fails to compile.
DECIDED: tests import every cap they exercise and build counts as cap plus or minus N — the ticket caps and `summaryTriggerCharacterCount` are exported for that.
DECIDED: hand-written tier 1 fixtures keep their five entries — a shape cannot be derived from a number; only the cap in the expected message is read.
DECIDED: `test/documentedCaps.test.mjs` checks the sentences in AGENTS.md, README.md and the spec-authoring skill that restate a cap — markdown cannot import, so a mismatch fails the suite instead.
DECIDED: `maximumValidationRetries` and `maximumReviewIterations` are exported so the same test checks the AGENTS.md sentence that caps both.
DECIDED: the standalone review workspace's `mr.md` and `post-body.md` are constants in `src/specFormat.ts` too — one list of every file name code uses, spec folder or not.
DECIDED: `SuiteResult` is its own pass or fail union, not the test reporter's outcome type — the two only happen to match.
DECIDED: `pipelineNodeNames` stays a hand-written list — it is the `--from` targets in run order and leaves out web-research on purpose.
DECIDED: the 65536 post-body cap keeps one pinned assertion — it is GitHub's limit, not a knob.
DECIDED: `--kind` with an unknown value now lists the kinds in `evalKinds` order (stage, router or summary).

## Deferred

- `~/.devpipe` is still spelled in `src/runLog.ts`, `src/observations.ts` and `src/worktree.ts`; sharing it raises whether `DEVPIPE_HOME` should move the two logs.
- Run-step labels (`route`, `issue-summary`, `validate`) stay `string` where a label is logged or printed.

## Verification

- 2026-12-17, unit: `npm test` green, 416 pass, 0 fail.
- 2026-12-17, unit: with every cap changed at once (line cap, ticket caps, summary trigger and limit, router cap, post-body cap) only the pinned post-body assertion and the prompt's 66% check failed.
- Not verified live: no run has executed on this branch.
