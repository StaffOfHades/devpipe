---
type: feature-summary
title: Model routing and escalation
description: A tool-less Haiku router rates each task trivial, standard or deep; a (stage, tier) table in code picks models, and failed gates escalate the implement model.
tags: [routing, models, escalation, complexity-tier]
sources:
  - "#5"
---

# Model routing and escalation

Full spec: #5. Shipped 2026-07-12 (code + router smoke test).

## Goal

Choose per-stage models per run by task complexity instead of a fixed matrix, with deterministic
escalation as the safety net. Underestimation costs more than overpayment, so every ambiguity biases up.

## Decisions

DECIDED: one Haiku call emits COMPLEXITY: trivial, standard or deep; code validates it and falls back to standard.
DECIDED: the (stage, tier) to model table lives in src/router.ts; no agent ever picks a model.
DECIDED: complexity.md in the spec folder records the tier; a run that finds it skips the router — the human override point.
DECIDED: the router is capped at maxTurns 2 and its prompt forbids performing the task — an uncapped router once spent $0.18 trying to do the work.
DECIDED: only the implement model escalates, one rung per tripped gate, monotonic within a run.
DECIDED: the route report prints from a finally block, so halted runs report like completed ones.
DECIDED: the table is a living document, calibrated against the run log.

## Later changes

- Escalation is capped and gated by human approval ([Escalation permission gating](./0016-escalation-permission-gating.md)); implement retries once on the same model first (#3).
- Stage evals pin their tier and router evals score the router alone ([Deterministic eval routing](./0021-make-eval-routing-deterministic-and-test.md)).
