---
type: feature-summary
title: Run cleanup with spec-folder archive
description: devpipe cleanup archives the working spec folder of every merged run with its history, removes worktree and branch, and says why each other run was kept.
tags: [cleanup, archive, worktree, spec-format]
sources:
  - "#22"
---

# Run cleanup with spec-folder archive

Full spec: #22. Shipped 2026-10-30; first real removal 2026-11-07 on devpipe run 0021.

## Goal

git worktree remove deletes the working spec folder silently, and that folder is the input for the lessons
file (#31). Cleanup is deterministic code, zero tokens, no network write.

## Decisions

DECIDED: eligibility is the MR state from the forge, read from publish.md's MR: line — the MR is the only record that the run's work landed.
DECIDED: the archive is a copy of the folder with its .git under ~/.devpipe/archive/, plus a committed cleanup.md of marker lines recording how the run ended.
DECIDED: the local branch is deleted with -D because squash merges look unmerged; the remote branch is never touched.
DECIDED: a dirty worktree or a branch ahead of its tracking ref keeps the run; no fetch is made.
DECIDED: --force applies only to named runs, so the unnamed form is safe by habit.
DECIDED: spec numbering counts archived runs, so a force-cleaned number is never reused.
DECIDED: the spec format has an explicit version (specFormatVersion, src/specFormat.ts), stamped per run and echoed in cleanup.md.
DECIDED: the marker parsers move to src/specFormat.ts, so version, parsers and lint change together.
DECIDED: the archive is never rewritten to a newer format; readers adapt on SPEC-FORMAT:.
DECIDED: the format lint is warn-only and mechanical, recorded as FORMAT-LINT: lines.

## Untested live

Interrupted-cleanup reuse, --force by name, glab and Bitbucket MR-state lookups.
