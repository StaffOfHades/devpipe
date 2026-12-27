---
type: feature-summary
title: Prune redundant, constant-restating and misplaced unit tests
description: "The unit suite loses its constant restatements, one duplicate, the phrasing-only prompt assertions and two of four same-claim summary tests; copied helpers move to test/helpers and misplaced tests to their layer's folder. No source, prompt or skill changes."
tags: [testing, unit-suite, cleanup]
generated:
  by: claude-code
  at: "2026-12-26T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/issues/84"
---

# Prune redundant, constant-restating and misplaced unit tests

## Goal

The unit suite holds no test that restates a constant, duplicates another test or pins prompt phrasing, and each test and shared helper sits where the repository's rules put it. Tracked as GitHub #84; test-only.

## Decisions

DECIDED: finished by hand, not by the run — the run stopped after plan (owner, 2026-12-26). A change that only deletes and moves tests has no path through tdd on a standard or deep tier: writing no test halts at tdd's exit, deleting without a marked test halts at the red check. Recorded by plan in the observations log.
DECIDED: phrasing-only prompt assertions are deleted, no evals added (ticket open question 1, plan's recommendation, taken without the owner's answer — revert here if evals are wanted). Checks on file names, marker lines, input labels and conditional prompt content stay.
DECIDED: of the four "untriggered ticket makes no summary call" tests, the two middle seams go (`ticketSummaryStep`, `ticketContextRunStart`); the record unit and the CLI test stay (open question 2, the audit's own preference).
DECIDED: the coverage baseline is `npm run test:coverage` on the base commit against the same command after, same machine and Node (open question 3) — the ticket's 89.55 / 87.92 / 93.50 came from another command and its function figure is unreachable with this one.
DECIDED: a prompt test that ties prose to a code constant stays — a drift check, not a behavior claim (ticket).
DECIDED: the ticket's list is the whole scope; `wrappedMarkers.test.mjs` still sits under `specification` while reading `src/stage/interactive.ts`.
DECIDED: `allowed` moves with `denied` — the same three files copied both.
DECIDED: the slow whole-run tests stay as they are (owner, 2026-12-26) — one test at 6.4 s and about a dozen at 2.5–4 s are accepted outliers; no file split, no shared runs.
DECIDED: the surviving `takeChoiceFlag` test is the one beside the parser (`test/commandLine.test.mjs`), now also asserting the error class; the `--route-tier` CLI tests stay.

## What changed

- Removed whole: the review map file-name list test, the loop-back table restatement, the old 100-line cap test, the `takeChoiceFlag` copy over tiers, "implement prompts describe a decision log", both middle-seam summary tests.
- Trimmed: the tdd stage test (tool list, write scope, interactivity, artifact name gone; marker and prompt-content checks stay), `reviewMapFileNames.length === 5`, the forge and tracker `typeof` loops with their method-name lists, and sentence-level matches in the merge-request, implement, review, second-pass router, plan, router and tdd prompt tests.
- New helpers: `test/helpers/guardrailAssertions.mjs` (`denied`, `allowed`, optional case label), `test/helpers/stagePrompts.mjs` (the 13 spec-writing prompts; `everyAgentStagePrompt()` adds merge-request, tickets and the standalone review, 17).
- Moved: `test/pipeline/pipeline.test.mjs` → `test/specification/specMarkers.test.mjs`, its `parseBaseCommitSha` test to `test/pipeline/baseCommit.test.mjs`; the `runValidationCommands` test to `test/pipeline/validation.test.mjs`.
- Wall clock: the give-up timer that four spawned-CLI tests race against the child's exit is now unreferenced (`observationsHarvestWiring`, `runInterruption`, `interruptReturnPaths`, `ticketSummaryCli`). Left pending, it held each file's process open for its full 10 or 60 seconds after the tests had passed, and the 60-second one set the suite's duration.

## Verification

Live, macOS, Node 26.12.0, 2026-12-26: `npm run test:coverage` on the base commit (5c5d28f) — 553 tests, 90.76 lines / 88.44 branches / 92.11 functions. After the change — 546 tests pass, 90.76 / 88.44 / 92.11. A first run after the change read 88.38 branches; per-file rows showed the difference in files no removed test touches (`observations.ts`, `routerInput.ts`), the known wobble between runs of one tree.

Same machine, same day: `node --test` over the built suite takes 33 s, down from 62 s, on the timer change alone; the four files run alone in 1.3–2.4 s each, from 10–61 s.

Repeat runs, same machine, same day: eight full `node --test` runs, 546 of 546 each; the four timer-changed files twelve more rounds at `--test-concurrency=4`, 15 of 15 each, no process left behind. Six runs back to back climbed from 32 s to 54 s with every test slower in proportion (load average 8) and returned to 33 s after a 90-second pause — machine load, not a leak.

Review feedback, 2026-12-26: the two review-prompt tests first rewritten to match only a file name could not fail on an empty list. They match the opening of each conditional sentence again; dropping either length guard, emptying the no-file branch or swapping the two lists in the compiled `reviewTddInstruction` each fails one test (tried by hand on `dist/`, then restored).

Review feedback, 2026-12-26, second round: trimming the tdd stage test left nothing tying the stage definition to its write scope — the guardrail tests built their context from a literal. The tdd write-scope test and the tdd and implement cases of `observationsWriteScope.test.mjs` now read `writeScope` from `pipelineStages`; tdd given `repository` or `spec-folder` fails two tests, implement given `spec-folder` fails one (tried on `dist/`, then restored).

## Untested

- Nothing replaces the deleted wording guards: a reword of the implement decision-log instruction, the merge-request "never copy the entries" line, the second pass's upward-bias wording or tdd's change-an-existing-test rule no longer fails a unit test; implement's decision log and plan skipping issue-summary.md have no eval (`docs/open-items.md`).
- The tdd stage's tool list, interactivity and artifact name have no unit check, as the ticket asked and like every other stage's: a tool added to a stage definition fails nothing free.
