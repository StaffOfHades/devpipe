---
type: feature-summary
title: Tighter types — unions by kind, guards at the boundaries, halt kinds typed per slot
description: "src/ loses its any, non-null assertions and boundary casts; eval definitions, eval results, transition rows, halt data and halt sites become unions keyed on their kind, and the transition table validator narrows an untyped table to the checked row type."
tags: [types, refactor, transition-table, evals, trackers]
generated:
  by: claude-code
  at: "2026-12-31T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/93"
---

# Tighter types — unions by kind, guards at the boundaries, halt kinds typed per slot

## Goal

Owner, 2026-12-31: let the type engine catch wiring errors and enforce constraints — more unions and type guards, less casting, fewer optional-field bags. Less, not none: a pairing known only when data is read keeps its runtime check.

## Decisions

DECIDED: runtime data shapes stay as they were — task files, `results.jsonl` lines, transition rows, run options. Tests and committed files pin them; only the types over them changed.
DECIDED: an unknown value is read through a guard, never a cast. `src/platform/narrowing.ts` holds them (`isRecord`, `isOneOf`, `stringField`, `isStringArray`, `keysOf`, `parseJsonRecord`, `childFailureOutput`); `keysOf` carries the one cast left in `src/`.
DECIDED: eval definitions are a union by `kind` (stage, tickets, summary, router; router again by task, ticket or requirements form), and the task validator returns each field typed. Eval results are a union by `kind`, with a separate type for lines recorded before 0021.
DECIDED: tracker and forge answers are declared response shapes, checked by nothing — fields a read does not gate on are optional. No schema dependency (`docs/open-items.md`).
DECIDED: a transition row is a union — plain, routing, immediate loop-back, deferred loop-back — so a loop-back row's traversal and halts are required by its type. A table arrives as `UncheckedTransitionRow`; `assertResolvableTable` narrows it to `TransitionRow`.
DECIDED: halt data is a union by halt kind, each kind with only the fields it reads; `resumeFlags: "implement-in-force"` requires its `retryContextFile`. A row slot takes one kind (`capHalt` a loop-back-cap halt, `routingHalt` a requirements-routing halt, …) and a row's own outcome halts only with `gate` or `retry-implement`, the kinds a guard supplies parts for.
DECIDED: each halt function declares the site parts it reads, and the interpreter calls it by name with exactly those. `transitionHaltKinds` stays as the set of kinds the validator and tests read; the interpreter no longer dispatches through it.
DECIDED: the validator refuses at runtime what the types refuse at compile time — a wrong kind in a slot, a slot's kind as a row outcome — so an untyped table cannot get past the narrowing.
DECIDED: `RunPipelineOptions` and `RunContext` are split by role with `extends` (flags, ticket, seams; location, settings, ledger). `RunStep` is a union of the setup steps, the two tool-less calls and the node names.
DECIDED: a guard match is a union by `matchKind` (plain, gate, printed-halt, trigger, validation-failure, web-questions, routing). `guardMatchKinds` names the kind each guard hands over, types the guard registry and derives `TransitionGuardKey`; a gate halt's site is its decision or its printed outcome, never both optional.
DECIDED: which guard a row pairs with which outcome is table data, so the validator checks it: `guardMatchKindsRowReads` names the kinds a row's outcome reads and a guard handing another is refused at resolution. The interpreter narrows at each read and throws where it defaulted to an empty string or list.
DECIDED: kept as a runtime check — the failure report a halt's validation report rewrite needs (`requiredPart`): the halt site takes any match's reading, and the validator already pairs a rewriting row with a validation-failure guard.
DECIDED: every `.devpipe.json` read and every observations log line goes through `parseJsonRecord`: a top level that is no object fails like a syntax error, under the catch the read already had.
DECIDED: a routing decision is a union by `source` — pinned or recorded carries three nulls, routed carries its context level and self report. The nulls stay in the value: the run log line and a test pin them.
DECIDED: a stage name is `StageName` in `stage` and `pipeline`; a node's definition is read through `stageDefinitionOfNode`, which refuses validate. Kept as `string` — stage names in `platform`, `agent` and `specification` (below the layer that owns the name type), `StageRunResult.stageName` (the router and summary calls log under step names), and `onlyStages`, which tests hand over invalid on purpose and the interpreter already parses into node names.
DECIDED: kept nullable — the second pass's unparseable tier and the strict answer reading: one null with one meaning, pinned by classifier stubs.

## Behavior that shifted

- `.devpipe.json` tracker config: a non-string `projectKey` or `issueType`, a non-boolean `publishOnMergeRequest` and a non-string transition name are dropped, where they passed through unread before.
- `validationCommands` that is present and not a list of strings halts at run start, beside the run cap, before routing or any stage, resuming as the invocation was started; a non-array used to read as no commands (a skipped gate) and a non-string entry reached the shell. The reason names the copy in force — the base commit's when it parses — and no resume node; the gates throw the same wording if the config changes under the run.
- `setupCommands` that is present and not a list of strings fails worktree setup naming the value, before any command runs; a non-string entry used to fail only when reached, a non-array ran nothing.
- A `.devpipe.json` holding `null`, an array or a primitive: the worktree copy is the not-valid-JSON error, the base-commit copy falls back to the worktree's; both used to crash on a property read.
- Observations log: a line missing a field its kind requires is skipped like a torn line.
- A custom table pairing a row with a guard that never hands the part its outcome reads is refused at resolution; it used to run and print a gate halt without a decision, or record an empty trigger or failure report.
- Eval loader: a missing `requirementsFile` is reported before a missing fixture; summary and tickets definitions carry no `taskDescription`.
- Hooks: a `file_path` or `command` that is not a string reads as absent.
- A custom table with a halt kind in another kind's slot is refused at resolution; it used to dispatch by the kind it named.

## What changed

- `src/platform/narrowing.ts` — new; its users are the hooks, guardrails, terminal, worktree setup, run interruption, publish, forge and tracker config reads.
- `src/commands/evals.ts` — definition and result unions, the typed validator.
- `src/forge/*.ts`, `src/tracker/*.ts` — response shapes, `readTrackerJson<Response>`.
- `src/pipeline/halt.ts`, `transitionTable.ts`, `transitionInterpreter.ts` — halt kinds, row union, validator checks, direct halt calls.
- `src/pipeline/nodes.ts`, `edgeRecord.ts`, `runStart.ts`, `runPipeline.ts`, `src/run/runLog.ts`, `src/routing/*.ts` — `isPipelineNodeName`, `loopBackEdgeOf`, `RunStep`, options split, `ComplexityTier` on the run log line.
- `src/pipeline/validation.ts`, `src/platform/worktree.ts`, `src/run/observations.ts` — checked config and log reads; `src/routing/routerInput.ts`, `tierResolution.ts` — the decision union; `src/stage/hooks.ts`, `guardrails.ts`, `interactive.ts`, `src/pipeline/tierSkip.ts`, `stagePrompt.ts` — typed stage and node names.
- `test/platform/narrowing.test.mjs` (seven tests), `test/pipeline/runShapeRefusals.test.mjs` (seven: misplaced halt kinds, mispaired guards), `test/pipeline/stageGates.test.mjs` (three: config shapes, copy in force), `test/pipeline/loopBackRecord.test.mjs` (one: run-start halt), `test/pipeline/runStartLog.test.mjs` (one: setup list shape), `test/run/observations.test.mjs` (one: malformed lines).

## Verification

- 2026-12-31, unit: `npm run test:coverage` green, 586 tests (566 before, twenty new); the suite was green after each slice.
- 2026-12-31, compile: `tsc` clean, also under `--noUnusedLocals`; `src/` holds no `any`, no non-null assertion and one `as` cast.
- 2026-12-31, data: all 230 lines of `evals/results.jsonl` fit the result union — every router line has its evaluation, every summary line its own, none of either carries a tier.

## Untested

- 2026-12-31: no live run, eval or tracker read was made; the forge and tracker classes have no unit tests of their own beyond the fake-CLI ticket context suites, so their response shapes are checked by the compiler alone.
- 2026-12-31: the stricter tracker config read was not tried against a real `.devpipe.json` with a Jira block.
