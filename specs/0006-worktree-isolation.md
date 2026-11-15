---
type: feature-summary
title: Worktree isolation for pipeline runs
description: Each run gets its own branch devpipe/NNNN-slug and a worktree under ~/.devpipe/worktrees; the checkout is never touched and the MR is the merge-back.
tags: [worktree, isolation, git, branches]
sources:
  - "#9"
---

# Worktree isolation for pipeline runs

Full spec: #9. Shipped 2026-07-13, verified live on the toy repo ($1.11).

## Goal

A pipeline run never touches the user's checkout: every stage, the validate node and the checkpoint hook
run in a dedicated worktree on the run's own branch.

## Decisions

DECIDED: the whole run is isolated, not just implement — the checkpoint hook was committing on the user's current branch.
DECIDED: worktrees live under ~/.devpipe/worktrees/repo-pathhash/ — no gitignore cooperation needed from target repos.
DECIDED: isolation is the default; --no-worktree opts out.
DECIDED: --spec resume reuses the worktree, or re-adds it from the surviving branch; git worktree prune runs before every add.
DECIDED: optional setupCommands in .devpipe.json run once on worktree creation; a failure stops the run before any tokens are spent.
DECIDED: the run branches from HEAD; uncommitted checkout changes are invisible to it by design.
DECIDED: spec numbering counts run branches as well as the checkout's specs/, so unmerged runs never collide.

## Later changes

- Working specs no longer travel on the branch ([Local working specs](./0017-local-working-specs.md)).
- devpipe cleanup archives and removes merged runs ([Run cleanup](./0019-run-cleanup.md)).
- The shared pipeline-start tag became a per-run base commit ([Stage guardrails](./0018-stage-guardrails.md)).
