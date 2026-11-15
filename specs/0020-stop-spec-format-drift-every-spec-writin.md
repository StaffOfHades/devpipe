---
type: feature-summary
title: Spec format drift fixed at the source
description: Spec-writing stages name the spec-authoring skill, implementation notes become a bounded decision log, and a print-only format lint reports drift at the stage that caused it.
tags: [specs, prompts, lint, evals]
generated:
  by: devpipe/merge-request
  at: "2026-11-03T21:55:25.387Z"
sources:
  - "#23"
---

# Spec format drift fixed at the source

Goal: every spec-writing stage follows the spec-authoring skill, implementation notes are a bounded decision log, and format drift shows at the stage that caused it instead of only at archive time.

Evidence: archived runs carried code fences in review and research documents, and documents of 144 to 340 lines against the 120-line cap. Nearly all of it came from builders that never named the skill.

## Decisions

DECIDED: name the skill in every spec-writing builder, not bare line caps — a cap without the skill was ignored in practice.
DECIDED: implementation notes are a decision log under the same 120-line cap — they were the worst overrun and grew with every retry.
DECIDED: the stage-end lint prints only, with no gate, no re-entry and no tokens — a format rule must never halt a paid run.
DECIDED: the lint runs after every pipeline agent stage, interactive included; standalone review and tickets stay unlinted because their documents are never archived.
DECIDED: a stage's own files print in full and earlier drift prints as one condensed line; a clean folder prints `format: none` — focus without hiding drift.
DECIDED: specFormatVersion stays 1 — skill wording now describes rules the lint already enforced, so no parser or lint rule changed.
DECIDED: expectedLintClean is set on the two full-pipeline evals and one review-only task; halt evals leave it unset because their open question or seeded spec is the point.
DECIDED: vendored skill copies in the calculator fixture are deleted — a tracked copy overrides the bundled skill, so evals had been measuring a frozen copy.

## Chosen solution

A hybrid of the robust and cheap-and-efficient archetypes. Builders share two prompt fragments in src/stages.ts, and the line cap comes from one owner, `specDocumentLineCap` in src/specFormat.ts. A content snapshot taken before and after each agent stage decides which spec documents the stage wrote; it is plain file reads with no git call, so it does not depend on the checkpoint hook. The print is a pure formatter in src/terminal.ts.

Git history was the alternative. It was rejected because it misses a file whose checkpoint commit failed and any in-session human edit. The eval is review-only (about $0.16 per harness run, against $0.30 to $0.45 for implement plus review) because review was the stage that drifted.

## Deferred

- Guard the pre-stage snapshot: a spec document that is not a regular file currently throws before the stage and ends the run. Fall back to an empty snapshot and test the pre-stage half.
- Implement plus review eval for the decision-log shape and retry supersede, added only if implementation notes drift again.
- audit.log change locations and console log levels, as a follow-up spec.
- Rewriting archived runs, lint rule changes, and the lessons file (next on the roadmap).

## Verification

- Unit suite, 115 passing: builder wording for every spec-writing stage, the stage-end print (clean, own-file, condensed, amended earlier document), eval scoring (unset, clean, drifted, no run log), and the seeded clamp folder linting clean.
- Not run: `devpipe eval` and any live pipeline run. Whether the reworded prompts stop drift is unmeasured.
- The review-only eval's regression claim is unverified: it has not been shown to fail against the previous builder.
- Review verdict: APPROVE, with one hardening finding (deferred above).
