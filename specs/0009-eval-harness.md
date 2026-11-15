---
type: feature-summary
title: Eval harness
description: devpipe eval runs fixed tasks against disposable fixture repos, scores outcome, verdict and check commands, and appends results tagged with the devpipe commit.
tags: [evals, harness, regression, fixtures]
sources:
  - "#12"
---

# Eval harness

Full spec: #12. Shipped 2026-07-13, verified live ($2.01 seed baseline).

## Goal

The measurement that tells whether a prompt, model or routing change reduced cost or nudging without
breaking outcomes: improvements land in durable assets, and the harness proves they were improvements.

## Decisions

DECIDED: an eval is a JSON definition in evals/tasks/ plus a fixture tree in evals/fixtures/; fixtures carry no .git and are initialized per run.
DECIDED: each eval runs in a temp copy with worktrees disabled — the copy is the isolation.
DECIDED: pass means outcome prefix match, verdict match when specified, every checkCommand exits 0, and no pipeline error.
DECIDED: a pipeline error in one eval records a failure and the harness continues.
DECIDED: results.jsonl is committed and tagged with the devpipe commit (dirty marker included); the baseline is the latest prior result per eval.
DECIDED: outcome capture reuses the run log through a per-eval DEVPIPE_RUN_LOG — one metrics path.
DECIDED: seed with 3 synthetic evals and accrue the rest: every correction that lands in a prompt gains a regression eval.
DECIDED: no CI integration — the harness spends real money and the owner runs it.

## Later changes

- Stage evals pin their tier; router evals score the router alone ([Deterministic eval routing](./0021-make-eval-routing-deterministic-and-test.md)).
- expectedLintClean scores the spec format ([Spec format drift](./0020-stop-spec-format-drift-every-spec-writin.md)).
