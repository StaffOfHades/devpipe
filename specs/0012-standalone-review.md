---
type: feature-summary
title: Standalone review entry
description: devpipe review reviews an existing merge request with the pipeline's review stage, from deterministic MR and linked-issue fetches, and publishes only in a separate step.
tags: [review, merge-request, standalone, forge]
sources:
  - "#15"
---

# Standalone review entry

Full spec: #15. Shipped 2026-07-17, verified live on a scratch GitHub PR ($0.19).

## Goal

devpipe review MR-ref reviews any merge request — own or a teammate's — with no context beyond the MR, the
code, linked tickets and repo docs, and never assumes unstated intent.

## Decisions

DECIDED: all MR context (title, description, refs, diff stat, linked issues) is fetched by deterministic code into mr.md and issue.md.
DECIDED: the MR head is checked out in a detached per-review worktree; the user's checkout is never touched.
DECIDED: the review stage and its system prompt are reused; a standalone prompt builder says no spec documents exist and unverifiable intent becomes a question.
DECIDED: the workspace lives under ~/.devpipe/reviews/ with no checkpoint hook — a standalone review commits nothing.
DECIDED: publishing is structurally two-step: the review writes review.md locally, and --post is a separate invocation that never runs the stage.
DECIDED: plain comment by default; --formal maps the verdict to the forge's formal review action.
DECIDED: one summary comment in v1; inline diff comments wait for real demand.

## Untested

--formal (GitHub forbids formal reviews on your own PR), glab and Bitbucket post paths, cross-fork PR fetch.
