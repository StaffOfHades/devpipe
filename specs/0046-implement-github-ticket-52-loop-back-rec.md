---
type: feature-summary
title: Loop-back table with a traversal record and soft caps across resumes
description: Loop-backs become rows of one code table, and a code-written edges.md record makes their soft caps hold across resumes.
tags: [pipeline, loop-back, soft-caps, resume, spec-record]
generated:
  by: devpipe/merge-request
  at: "2026-12-20T21:16:11.865Z"
sources:
  - "#52"
---
# Loop-back table with a traversal record and soft caps across resumes

Ticket #52; first slice of the transition table that #30 completes. Related: [Transition-table orchestration](./0001-transition-table-orchestration.md), [Escalation permission gating](./0016-escalation-permission-gating.md), [Pipeline file split](./0040-pipeline-split.md).

## Goal

The validate → implement, review → implement and NEEDS-WEB counters lived in memory, so every resume reset them and a resumed run could loop without limit. Loop-backs are now rows of one table in `src/pipeline/nodes.ts`. Each traversal appends a line to the spec folder's `edges.md`, and per-edge and per-run caps count from that record, so they hold across resumes.

## Decisions

DECIDED: caps are per-edge constants (2, 2, 1, 1); only the run cap (default 5, `.devpipe.json` key `maximumLoopBacksPerRun`) is configurable, read from the base commit so a stage cannot change it mid-run.

DECIDED: NEEDS-WEB is one row per emitting stage (plan, research), cap 1 each, and it halts at its cap instead of continuing — a second round with the same tools rarely answers what the first could not.

DECIDED: a human resume into an edge's target is not a traversal; the resume's approval comes through grants.

DECIDED: the first resume after a cap halt records one grant. An edge cap trip grows that edge's allowance and the run allowance by the edge's cap; a run cap trip grows the run allowance, and an edge also at its allowance grows by its own cap — so a runaway halts again after each batch.

DECIDED: no other halt (stall, gate, escalation approval, usage limit) records a grant.

DECIDED: a validate stall — same failing commands, same normalized report tail, and an unchanged worktree since the previous attempt in this invocation — halts before the next retry. No test-runner output is parsed.

DECIDED: a NEEDS-WEB traversal is recorded only after its round finishes without a halt; an interrupt, usage limit or missing output spends no allowance.

DECIDED: in `--stages` runs only the NEEDS-WEB round is a traversal; validate failure and REQUEST_CHANGES still halt and record nothing.

DECIDED: `edges.md` is code-written; a hand edit binds (deleting lines lowers counts), a malformed file or invalid run-cap value halts rather than reading as zero, and the next stage's prompt does not announce the edit.

## Chosen solution

One `loopBackEdges` table in `src/pipeline/nodes.ts`: edge, from, to, trigger, cap. `src/pipeline/edgeRecord.ts` owns the three event lines (traverse, halt, grant), the strict parser, counts and allowances, and `loopBackDecision`, which both loops ask before traversing. Counts are line counts; the stored numbers are for humans. The four halt sites keep their own messages and resume flags, and one grant hook runs once per invocation before routing.

Why: it meets every acceptance criterion with the least surface, and #30 restructures the loops anyway. Rejected: writing the grant at halt time (faster, but it dates an approval no human has given) and a shared halt builder with a config-reader refactor (touches validate and every stage entry before #30's design).

## Deferred

- #30: lift the forward transitions, tier skips and gating into the table; merge the two loops; fold the four halt sites.
- New loop-backs (tdd → research, implement → research) and their markers: later rows.
- Stall detection for review: no deterministic signal exists.
- Edge and run counts in `runs.jsonl`: not in scope.
- Worktree fingerprint sees untracked files by name only: accepted limit in `docs/open-items.md`.
- A setup command whose shell swallows Ctrl+C keeps devpipe running until it ends: predates 0027; accepted limit, cause inferred.
- Stall normalizer against real jest, vitest and RSpec output: unverified live.

## How verified

- 2026-12-20, `npm test` (unit, fake CLIs): 496 tests, all pass. Covers counts across a resume, per-edge and per-run halts across two edges, grant lines, the stall halt under both conditions, a `--stages` traversal, a malformed record failing closed, and a full review → implement → review → implement loop halting at its cap.
- `test/repository/documentedCaps.test.mjs` checks AGENTS.md, README and open items against the table's values; the format lint skips `edges.md`.
- Live: none. No prompt or skill changed, so no eval was added.
- Final review approved with no blocking findings. One non-blocking gap: the NEEDS-WEB skip hint's positive branch has no test.
