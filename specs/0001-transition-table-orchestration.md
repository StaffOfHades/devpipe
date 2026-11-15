---
type: feature-summary
title: Transition-table orchestration
description: The linear stage loop becomes a deterministic transition table over marker lines, with gates, capped feedback edges, a code validate node and --spec/--from resume.
tags: [orchestration, gates, resume, validation]
sources:
  - "#4"
---

# Transition-table orchestration

Full spec: #4. Shipped 2026-07-12, verified live on the toy repo ($2.19).

## Goal

Non-linearity — gates, feedback edges, halts — becomes guarded transitions in code over machine-readable
marker lines in the stage artifacts, never an agent router.

## Decisions

DECIDED: transitions key on marker lines (VERDICT:, OPEN:) parsed from artifacts by code; orchestration never lives in prompts.
DECIDED: an OPEN: line counts as unresolved only when the next non-blank line is not a DECIDED: line.
DECIDED: marker parsing tolerates numbered suffixes (OPEN-1:) — a numbered OPEN once slipped past the gate and spent $0.90.
DECIDED: validation is a model-free node running validationCommands from the target repo's .devpipe.json.
DECIDED: validation failure (validation.md) and REQUEST_CHANGES (review.md) re-enter implement; caps are per-run totals of 2, then halt.
DECIDED: retry context is passed by referencing artifact files, never transcripts.
DECIDED: a review.md without a VERDICT line halts — an unreadable gate is a tripped gate.
DECIDED: resume is --spec NNNN-slug plus --from node, running the full state machine; --stages stays a manual sequential mode.
DECIDED: halts print the exact resume command.

## Later changes

- The pipeline-start tag became a per-run base commit ([Stage guardrails](./0018-stage-guardrails.md)).
- --stages runs gained the validate, verdict and solution gates on 2026-11-14 (#3).
