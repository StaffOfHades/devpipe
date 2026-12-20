---
type: feature-summary
title: Loop-back table with a traversal record and soft caps across resumes
description: Loop-backs become rows of one code table, and a code-written edges.md record makes their soft caps hold across resumes.
tags: [pipeline, loop-back, soft-caps, resume, spec-record]
generated:
  by: devpipe/merge-request
  at: "2026-12-20T22:05:51.776Z"
sources:
  - "#52"
---
# Loop-back table with a traversal record and soft caps across resumes

Ticket #52; first slice of the transition table that #30 completes. Related: [Transition-table orchestration](./0001-transition-table-orchestration.md), [Escalation permission gating](./0016-escalation-permission-gating.md), [Pipeline file split](./0040-pipeline-split.md).

## Goal

The validate → implement, review → implement and NEEDS-WEB counters lived in memory, so every resume reset them and a resumed run could loop without limit. Loop-backs are now rows of one table in `src/pipeline/nodes.ts`. Each traversal appends a line to the spec folder's `edges.md`, and per-edge and per-run caps count from that record, so they hold across resumes.

## Decisions

DECIDED: per-edge caps are code constants (validate → implement 2, review → implement 2, plan → web-research 1, research → web-research 1); only the run cap is configurable, via `maximumLoopBacksPerRun` read from the base commit, default 5 — the ticket names one key, and a stage cannot raise the cap mid-run.

DECIDED: a present but non-positive or non-integer run cap halts the run instead of being skipped — gates never fail open.

DECIDED: NEEDS-WEB has one row per emitting stage (plan, research), cap 1 each, and halts at its cap instead of continuing — a second round with the same tools rarely answers what the first could not.

DECIDED: a human resume into an edge's target is not a traversal — the resume is the approval, and it comes through grants.

DECIDED: the first resume after a cap halt grants one batch, whatever flags it names: an edge trip grows that edge's allowance and the run allowance by the edge's cap; a run trip grows the run allowance by the run cap, plus the edge's own cap if that edge is also at its allowance — so a runaway halts again after each batch. No other halt (stall, gate, escalation approval, usage limit) grants anything.

DECIDED: a validate stall — same failing commands, same normalized output tail, same worktree fingerprint as the previous attempt within one invocation — halts before the next retry; the first failure after a resume is never a stall. Normalization is narrow (ANSI codes, duration tokens, timestamps, trailing whitespace) because a false stall halts correct work, while a missed one only spends a capped retry.

DECIDED: a NEEDS-WEB traversal is recorded only after its round ends without a halt; an interrupt, usage limit or missing output spends no allowance.

DECIDED: in `--stages` runs only the NEEDS-WEB round is a traversal; validate failure and REQUEST_CHANGES still halt as before and record nothing.

DECIDED: `edges.md` is code-written and committed on write; a hand edit binds (deleting lines lowers counts), an unreadable file halts naming it rather than reading as zero, and the next stage's prompt does not announce the edit.

## Chosen solution

`loopBackEdges` in `src/pipeline/nodes.ts` holds the rows (edge, from, to, trigger kind, cap). `src/pipeline/edgeRecord.ts` owns the three event lines (traverse, halt, grant), the strict parser, counts, allowances and `loopBackDecision`, which both loops ask before traversing. Counts are line counts; the numbers written in the record are for people. Each halt site keeps its own message and resume flags, one grant hook runs once per invocation before routing, and loop-back banners show counts against allowances on the target node only; the review banner adds its round number.

Why: it meets every acceptance criterion with the least surface, and #30 restructures the loops anyway. Rejected: writing the grant at halt time (it dates an approval no human has given) and a shared halt builder with a config-reader refactor (it reaches into validate and every stage entry before #30's design).

## Deferred

- #30: lift forward transitions, tier skips and gating into the table; merge the two loops; fold the four halt sites.
- New loop-backs (tdd → research, implement → research) and their markers: later rows.
- Stall detection for review: no deterministic signal exists.
- Edge and run counts in `runs.jsonl`: out of scope.
- Fingerprint sees untracked files by name only; over 256 MB of status or diff, or a git failure, yields no fingerprint, so a stall is missed and the cap bounds the cost. Recorded in `docs/open-items.md`.
- No run-level test for the guard that stops two failed fingerprints matching; the NEEDS-WEB skip hint's positive branch is untested.
- Stall normalizer against real jest, vitest and RSpec output: unverified live.
- A setup command whose shell swallows Ctrl+C keeps devpipe running until it ends: predates this change; cause inferred, not reproduced; recorded in `docs/open-items.md`.

## How verified

- Unit, 2026-12-20 (`npm test`, fake CLIs): 498 tests, all pass. Covers counts across a resume, per-edge and per-run halts across two edges, grant lines, both stall conditions, a `--stages` traversal, a malformed record failing closed, and a full review → implement → review → implement run halting at its cap.
- A 3 MB validation fixture: the new test fails on the commit before the fingerprint fix (git buffer overflow) and passes after it.
- Repository tests: `documentedCaps.test.mjs` checks AGENTS.md, README and open items against the table's values; the format lint skips `edges.md`.
- Live: none. No prompt or skill changed, so no eval was added. Final review approved with no blocking findings.
