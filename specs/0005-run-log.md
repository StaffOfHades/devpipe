---
type: feature-summary
title: Per-run cost and turns log
description: Every pipeline run appends one JSONL line to ~/.devpipe/runs.jsonl with per-stage model, cost, turns and duration plus tier, escalations and outcome.
tags: [run-log, metrics, jsonl, cost]
sources:
  - "#8"
---

# Per-run cost and turns log

Full spec: #8. Shipped 2026-07-13, verified live on both exit paths.

## Goal

The data source for tier calibration, the Haiku trivial-implement experiment and the eval harness.

## Decisions

DECIDED: one global log at ~/.devpipe/runs.jsonl, overridable by DEVPIPE_RUN_LOG; entries carry repositoryPath for per-repo slicing with jq.
DECIDED: one line per run with a nested stages array, so run-level context stays attached to its stages.
DECIDED: the append happens in runPipeline's finally block — one write site covers completion, every halt, manual runs and thrown errors.
DECIDED: the router call appears as a route pseudo-stage entry.
DECIDED: stage result text is excluded — transcript noise, not metrics.
DECIDED: a failed log write prints a warning and never fails a paid run.
DECIDED: schema changes bump schemaVersion; old lines are never rewritten.

## Later changes

- Stage entries gained endedEarly and tokenUsage on 2026-11-14 (#3).
- The eval harness reuses this log through a per-eval DEVPIPE_RUN_LOG ([Eval harness](./0009-eval-harness.md)).
