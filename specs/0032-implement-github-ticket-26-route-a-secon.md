---
type: feature-summary
title: Second routing pass on requirements.md
description: After plan's gate passes, a second tool-less Haiku rating of requirements.md sets the tier for every later node, so routing judges the refined requirements rather than only the task title.
tags: [routing, router, complexity-tier, model-selection, run-log]
generated:
  by: devpipe/merge-request
  at: "2026-12-16T16:17:52.169Z"
sources:
  - "#26"
---
# Second routing pass on requirements.md

Issue #26. Builds on [Model routing and escalation](./0002-model-routing-and-escalation.md), [Deterministic eval routing and router evals](./0021-make-eval-routing-deterministic-and-test.md), [Router rates the ticket text on --issue runs](./0022-implement-github-ticket-25-router-rates-.md) and [Ticket context summary and remote-link cap for --issue runs](./0031-implement-github-ticket-61-ticket-contex.md).

## Goal

The first rating (task or ticket text, before plan) nearly always picked deep, likely for lack of context. A second tool-less Haiku rating of requirements.md, taken once plan's gate passes, now sets the tier for every node after plan. The first rating still sets only plan's model. Two steps make this an experiment; changing or removing the first step is later work.

## Decisions

DECIDED: every node after plan follows the second tier, tdd and merge-request included — tdd takes implement's model by design.
DECIDED: web-research run from plan's NEEDS-WEB uses the first tier — it runs before plan's gate passes.
DECIDED: the second call reads requirements.md plus the first tier, never the ticket — requirements are the refined record of it.
DECIDED: the second pass moves at most one rung; two rungs halt before research for approval — mirrors escalation's one-rung cap.
DECIDED: a failed or unparseable second answer halts with no fallback tier — a silent fallback would hide the failure.
DECIDED: the second rating is never shown for approval; the human overrides by editing complexity.md and resuming — the step stays autonomous.
DECIDED: the second pass is a code step, not a stage — orchestration stays in TypeScript and the router only rates.
DECIDED: devpipe review and devpipe tickets keep one routing pass — neither has a plan stage.
DECIDED: a pinned eval tier or a hand-edited complexity.md overrides both passes — no router call happens.
DECIDED: a resume without a second rating, and a --stages list holding plan and a later node, rate before the first node after plan — the first gate alone is not enough.
DECIDED: complexity.md line 1 holds the effective tier, both ratings follow — every first-line reader stays correct and the two ratings stay comparable.
DECIDED: the requirements prompt is a separate file; the first pass's prompt and input stay byte-identical — the first pass remains an untouched control.
DECIDED: the run log gains an additive requirementsRouting field and a tier on each rating; schemaVersion stays 1 — older lines still read.
DECIDED: a downgrade eval fails when the router holds the first tier — the one-rung tolerance must not let a hold pass.

## Chosen solution

Status-quo layout plus a `--route-tier <tier>` flag as the approval path for a two-rung halt. A guard runs before every node after plan in the pipeline loop, so the NEEDS-WEB transition, plan's gate, `--from research` and later resumes share one rule. Hand edits are detected from the spec repo's git state (dirty, or last commit not the complexity.md write); a git failure reads as edited, so the file is never re-rated over. Why: it meets every criterion, keeps the first pass an untouched control, and reuses edit-and-resume; a typed record module and a routing module split cost several times the diff for a step expected to change.

## Deferred and follow-ups

- Review follow-ups, addressed 2026-12-17: `--route-tier` without `--spec` is a usage error before any run starts; a hand-edited complexity.md prints one route line, and an edit made while plan runs sets the tier for the rest of that run; a test covers the two-rung halt under `--stages`.
- Review follow-ups, not addressed: resume run-log lines show the effective tier under source `recorded` (the field's comment now says so); no test covers the halt's resume command on a `--from solution` resume.
- Not taken: a typed complexity-record module, the routing module split, re-halting on resume without the flag.
- Out of scope: routing on research.md or later, more than two ratings, changing the (stage, tier) table or escalation ladder, comparing one versus two ratings on cost or quality.
- Pre-0017 spec folders carry a complexity.md committed by adoption; it reads as hand-edited and binds.

## Verification

Unit, 2026-12-17: `npm test` passed, 459 tests, 0 failing, on the branch merged with master. The routing tests use injected classifiers and a fake stage CLI, so they spend no tokens; they cover ordering, overrides, resume, skips, the record and the run log. Review probed the two-rung halt and its approve and keep commands by hand with the same fake CLI.

Evals, 2026-12-17: the three requirements router evals ran with `devpipe eval --only`. Upgrade (trivial → deep) and hold (standard) passed exact on one run each. Downgrade (deep → trivial) ran five times: four picked trivial, the first picked standard, which fails under the exact rule.

Untested live: the other evals were not re-run, and Haiku's movement on real requirements documents is unmeasured. No live run has reached a two-rung halt or `--route-tier`.
