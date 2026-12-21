---
type: feature-summary
title: Pipeline transitions as one data table
description: Every pipeline transition becomes a row of one table run by one interpreter for full and --stages runs, retiring the duplicated if-chains that named workflows would otherwise have to lift.
tags: [pipeline, transitions, orchestration, refactor, stages]
generated:
  by: devpipe/merge-request
  at: "2026-12-21T02:59:18.534Z"
sources:
  - "#30"
---

# Pipeline transitions as one data table

## Goal

Every transition the pipeline takes is a row of one plain-data table in `src/pipeline/transitionTable.ts`, and one interpreter, `src/pipeline/transitionInterpreter.ts`, runs it for full runs and `--stages` runs. The if-chain in `runPipeline` and the parallel loop in `manualStages.ts` are retired. No observable behavior changes except two CLI rejections that replace a silent no-op and a run that could not finish. This is the prerequisite for named workflows (ticket #18). Builds on [Transition-table orchestration](./0001-transition-table-orchestration.md), [One gate table for both loops](./0039-node-gate-table.md), [Pipeline file split into folders](./0040-pipeline-split.md) and [Loop-back table with a traversal record](./0046-implement-github-ticket-52-loop-back-rec.md).

## Decisions

DECIDED: behavior-preserving refactor; any observable change is a defect — the ticket's bar, covering halt text, spec files, banners, edges.md and run-log lines.
DECIDED: rows name guards and halt kinds by string key, resolved against registries in one file; a missing key fails before any node runs — keeps the table plain data and lets a test-only table run.
DECIDED: the four loop-back halt sites fold into a small set of halt kinds, with per-row data keeping every message unchanged — one halt path, not per-site code.
DECIDED: the second routing pass is table rows, so a later row can route back to it — the requirements-tier rating must stay a transition, not a run-level step.
DECIDED: web-research stays a bench stage reached only through NEEDS-WEB rows or `--stages web-research`; `--from web-research` is refused at the CLI before any spend, naming both ways in — no full-run edge leaves it, so the run could never finish.
DECIDED: implement-model escalation stays outside the table and its edge counts — it keeps its own ladder and never reads edges.md.
DECIDED: the usage-limit halt stays in the run's catch, not a halt kind — the error is thrown across the interpreter and from the first routing pass.
DECIDED: a `--stages` list naming anything that is not a pipeline node is an error before the run starts — no worktree, no router call; for tickets the message points at `devpipe tickets <doc>` — it would otherwise run nothing and log completed.
DECIDED: publish stays in merge-request's node action, so the phase order matches the old loop; the table resolver refuses any marker or exit row on a node whose action publishes — such a gate would run after the outward write and its resume would publish again.

## Chosen solution

Hybrid. Scope follows the minimal archetype: two new files (the table and the interpreter), halt kinds added to `halt.ts`, `agentNode.ts` and `reviewGate.ts` untouched, `manualStages.ts` deleted. Rows follow the more ambitious archetype: string keys instead of function values. Why: behavior preservation is the top-ranked criterion, and the larger variant's extra file moves added risk without gaining an acceptance criterion.

The interpreter keeps the old per-node phase order: routing check, step tracker, tier skip, entry gates, node action, output halt, NEEDS-WEB record, marker rows, exit gates, edge rows. Reordering would move side effects (the red-check commit, the status-quo stub, review retirement). Forward and tier-skip rows are derived from `nodeAfter` and `stageSkippedAtTier`, so the existing seeds stay the single source.

## Deferred and follow-ups

- The second routing rating in `--stages` runs at the start of the next listed node instead of right after plan's exit gate, with nothing printed in between.
- Publish (push, MR, ticket note) runs in merge-request's node action, ahead of that node's marker and exit rows; the table resolver refuses such rows. Moving publish behind them is deferred, not rejected: the owner files it as a follow-up ticket before named workflows (#18) add rows.
- The run context is updated in place and read back by the run's finally and catch. Named workflows inherit that shape.
- Not built: new loop-backs (tdd to research, implement to research), named workflows and their flags (#18), review stall detection, escalation looping back to the routing pass (now one row away).
- A `--stages` validation failure computes a worktree fingerprint that nothing reads. Harmless; a cleanup candidate.

## Verification

- 2026-12-20, unit suite (`npm test`): 522 pass, 0 fail, after the review round.
- Unit tests cover the paths the old loops covered. The transition-table test runs real fake-CLI runs and asserts outcomes, resume lines, banners, edges.md and spec content.
- Two tests in the stage-gate test file were rewritten. Each asserts the same outcomes; the check that gates are called only from the table now names more guards.
- Probed by hand against the built code with the fake CLI, not in tests: a `--stages` list of web-research alone, and implement and review with approval.
- 2026-12-20, review round: unit tests added for the `--stages` refusal (tickets alone, plan with tickets), `--from web-research` at the CLI, the NEEDS-WEB cap halt's round-skip line for plan and research, and the resolver refusing a marker or exit row on merge-request.
- 2026-12-20, full eval pass (`devpipe eval`) at 420fe73, live: 25 of 25 pass, $4.59 — 11 stage tasks, the summary task, 13 router tasks (11 exact, 2 over by one). Results in `evals/results.jsonl`.
- That pass is the only live model run: full runs to completion, `--stages` runs, and halts on an open question, divergent solutions and a review requesting changes. No loop-back, NEEDS-WEB round, escalation or resume ran live. The pass predates the review round's changes (the two CLI rejections and the resolver refusal), which are unit-tested only.
