---
type: feature-summary
title: Pipeline transitions as one data table
description: Every pipeline transition becomes a row of one table run by one interpreter for full and --stages runs, retiring the duplicated if-chains that named workflows would otherwise have to lift.
tags: [pipeline, transitions, orchestration, refactor, stages]
generated:
  by: devpipe/merge-request
  at: "2026-12-21T04:21:48.881Z"
sources:
  - "#30"
---

# Pipeline transitions as one data table

## Goal

Every transition the pipeline takes is a row of one plain-data table in `src/pipeline/transitionTable.ts`, and one interpreter, `src/pipeline/transitionInterpreter.ts`, runs it for full runs and `--stages` runs. The if-chain in `runPipeline` and the parallel loop in `manualStages.ts` are retired. Behavior is unchanged except two CLI refusals (see Decisions). Prerequisite for named workflows, ticket #18. Builds on [Transition-table orchestration](./0001-transition-table-orchestration.md), [One gate table for both loops](./0039-node-gate-table.md), [Pipeline file split into folders](./0040-pipeline-split.md) and [Loop-back table with a traversal record](./0046-implement-github-ticket-52-loop-back-rec.md).

## Decisions

DECIDED: behavior-preserving refactor; any observable change is a defect — the ticket's bar, covering halt text, spec files, banners, edges.md and run-log lines.
DECIDED: rows name guards and halt kinds by string key, resolved against registries in one file; a missing key refuses the table before any node runs — keeps the table plain data and lets a test-only table run.
DECIDED: the loop-back halt sites fold into seven named halt kinds, with per-row data keeping every message — one halt path, not per-site code.
DECIDED: the second routing pass is two table rows, so a later row can route back to it — the requirements-tier rating stays a transition, not a run-level step.
DECIDED: in `--stages` runs the second rating moves to the start of the next listed node, with nothing printed in between — one row shape serves both run modes.
DECIDED: web-research stays a bench stage reached only through NEEDS-WEB rows or `--stages web-research`; `--from web-research` is refused at the CLI before any spend — no full-run edge leaves it, so a run could never finish.
DECIDED: a `--stages` list naming anything but an agent stage is refused before any worktree, router call or run-log line; tickets points at `devpipe tickets <doc>`, validate at `--stages implement` and `--from validate` — each ran nothing and logged completed.
DECIDED: implement-model escalation stays outside the table and its edge counts — it keeps its own ladder and never reads edges.md.
DECIDED: the usage-limit halt stays in runPipeline's catch, not a halt kind — the error is thrown across the interpreter and from the first routing pass.
DECIDED: publish stays in merge-request's node action, so the phase order matches the old loop; the resolver refuses, on a node whose action publishes, any marker or exit row and any edge row that halts or loops back — its resume would publish again. Edge rows that advance or end stay allowed.

## Chosen solution

Hybrid. Scope follows the minimal archetype: two new files (the table and the interpreter), halt kinds in `halt.ts`, `agentNode.ts` and `reviewGate.ts` untouched, `manualStages.ts` deleted. Rows follow the fuller archetype: string keys, not function values. Why: behavior preservation ranks first, and the larger variant's extra file moves added risk without gaining an acceptance criterion.

The interpreter keeps the old per-node phase order: routing check, step tracker, tier skip, entry gates, node action, output halt, NEEDS-WEB record, marker rows, exit gates, edge rows. Reordering would move side effects (the red-check commit, the status-quo stub, review retirement). Forward and tier-skip rows derive from `nodeAfter` and `stageSkippedAtTier`, so the existing seeds stay the single source.

## Deferred and follow-ups

- Publish moving behind merge-request's marker and exit rows is deferred, not rejected: a follow-up ticket lands before #18 adds rows.
- The `--from web-research` refusal names that stage literally; a later bench stage would need its own line.
- A `--stages` validation failure computes a worktree fingerprint that nothing reads. Harmless; a cleanup candidate.
- Not built: new loop-backs (tdd to research, implement to research), named workflows and their flags (#18), review stall detection, escalation looping back to the routing pass (now one row away).

## Verification

- 2026-12-20, unit suite (`npm test`), review round 2: 522 pass, 0 fail. Round 1 had 515; the seven new tests cover the two refusals, the NEEDS-WEB round-skip line for plan and research, and the resolver refusal on merge-request.
- 2026-12-21, by hand after an independent review of round 2, no devpipe run: `--stages validate` refused, the resolver refusal widened to halting and loop-back edge rows. Unit suite: 527 pass, 0 fail (five new tests). No eval rerun; no eval lists validate or adds a row on merge-request.
- Two stage-gate tests were rewritten; each keeps its outcomes, and the gate-caller check names more guards. No other existing test changed.
- 2026-12-20, full eval pass (`devpipe eval`) at 420fe73, live: 25 of 25 pass, $4.59 — 11 stage tasks, the summary task, 13 router tasks. Results in `evals/results.jsonl`. The pass predates round 2's CLI and resolver refusals, which are unit-tested only.
- 2026-12-20, the 11 stage evals at 91321e6 (round 2), live, $4.34: 10 pass; `add-average-function` completed with the expected verdict and checks and failed only the format lint, on a wrapped review.md line starting with the word DECIDED. Its one rerun passed ($1.58). The router and summary evals were not rerun; round 2 changed no code they call. The refusals themselves fire in no eval.
- No prompt or skill changed, so no regression eval was added.
