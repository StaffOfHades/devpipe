---
type: feature-summary
title: One runner for standalone stages
description: devpipe review and devpipe tickets route, run, harvest and log their one stage through a shared runner instead of two copies of the same sequence.
tags: [refactor, review, tickets]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/74"
---

# One runner for standalone stages

Builds on [Pipeline file split into folders](./0040-pipeline-split.md).

## Goal

`src/review.ts` and `src/tickets.ts` each spelled the same sequence — route, banner, run the stage, harvest observations, write a fifteen-field run log line in a `finally` — and differed only in their inputs. Step 5 of the module split. Written by hand in a Claude Code session: no spec issue, no working spec folder.

## Decisions

DECIDED: `runStandaloneStage` in `src/standaloneStage.ts` owns the sequence; a command passes the stage name, its two directories, the router text, the run log task text, a prompt builder and `reportOutcome`, which reads what the stage wrote, prints the next step and returns the run log outcome.
DECIDED: the conversational session is the runner's choice from `conversationalOnTerminal` and the TTY — tickets asks for it, review does not.
DECIDED: `reviewMapChangedPaths` and `reviewMapReport` move verbatim to `src/reviewMapReport.ts` — `devpipe review` no longer imports from `src/pipeline/`.
DECIDED: `stageDefinitionByName` moves verbatim to `src/stages.ts`, beside the list it searches; both commands' own lookups go.
DECIDED: the existing tickets failure test also reads the run log line (one line, `manualStages`, folder name, task text, tier, `error:` outcome) — the `finally` had no test.

## Behavior changes

- A tickets run's `startedAt` is taken after the bundled skills install, not before — review already did.
- A missing review or tickets stage definition throws `unknown stage: <name>` before any run log line, where review wrote a line first. Unreachable: both are in `pipelineStages`.

## Deferred

- Steps 6 and 7: folder layout with a layer test, optional specFormat and tdd splits.

## Verification

- 2026-12-18, unit: `npm test` green from an emptied `dist/`, 464 pass, 0 fail; `tsc --noUnusedLocals` reports nothing in the touched files.
- Not verified live: no `devpipe review` or `devpipe tickets` has run on this branch; a successful standalone run has no unit test either.
