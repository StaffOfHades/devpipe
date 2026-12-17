---
type: feature-summary
title: One agent session seam
description: The SDK's query() is called in one file, the router and ticket summary share one tool-less call, and headless and interactive stages build their session options in one place.
tags: [refactor, modules, sdk, portability]
generated:
  by: claude-code
  at: "2026-12-17T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/71"
---

# One agent session seam

Builds on [Leaf module fixes before the module split](./0037-leaf-module-fixes.md).

## Goal

`query()` was called in four files, each with its own copy of the message loop, the usage-limit watch and the result reading; the router's copy had already drifted from the other three. Step 2 of the module split: one seam, so a harness swap (principle 5) touches one file. Written by hand in a Claude Code session: no spec issue, no working spec folder.

## Decisions

DECIDED: `src/agentSession.ts` holds the only `query()` call (`openAgentSession`) and `runHeadlessSession`, the loop a stage, the router and the ticket summary share — watcher, progress line, result reading, usage-limit error.
DECIDED: `runToolLessCall` is the router's and the summary's one shape — no tools, no MCP server, two turns; `askRouter` and `askTicketSummary` keep their signatures and call it.
DECIDED: `src/stageSession.ts` owns `stageSessionOptions`, `runStage` and `StageRunResult` — two files, not one, because the options need `stageEffortLevel` from the router and the router needs the tool-less call.
DECIDED: the interactive session keeps its own message loop (turn handshake, approval, readline) and takes only the opener and the options from the seam — it has no test, so it changes as little as possible.
DECIDED: the turn cap stays the headless session's alone; `stageSessionOptions` leaves it out, as the interactive session always did.
DECIDED: `StageTokenUsage` and `stageTokenUsageFromResult` move from `src/runLog.ts` to the seam — they read an SDK message; the run log imports the type.
DECIDED: the router call now throws `UsageLimitReachedError` when the SDK throws after the limit was reached, as stages and the summary did — before, that one path surfaced the raw error and the run ended without a resume command.
DECIDED: `src/claudeCli.ts` stays its own file until the folder step — its three tests import it by path.

## Deferred

- Steps 3 to 7: one gate table for both loops, `src/pipeline.ts` split into folders, a shared standalone-stage runner, the folder layout with a layer test, the optional specFormat and tdd splits.
- SDK types are still imported by `src/stages.ts`, `src/hooks.ts`, `src/guardrails.ts`, `src/terminal.ts`, `src/claudeCli.ts`, `src/router.ts` and `src/interactive.ts` — types only; they join the seam's folder in step 6.

## Verification

- 2026-12-17, unit: `npm test` green, 462 pass, 0 fail — stage, router and summary sessions run through the fake CLI, which logs model, turn cap and both prompts.
- 2026-12-17, static: no runtime import cycle in `src/`; pipeline and interactive no longer import each other.
- Untested: the interactive session on the new opener, and the router's usage-limit catch.
- Not verified live: no run has executed on this branch.
