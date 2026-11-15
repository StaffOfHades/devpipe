---
type: feature-summary
title: Local working specs, committed summary
description: Working spec folders stay in the run worktree, untracked and versioned in their own git repo; the merge-request stage writes one committed summary, and push plus MR creation are deterministic code.
tags: [specs, worktree, audit-trail, publish]
sources:
  - "#20"
---

# Local working specs, committed summary

Full spec: #20. Shipped 2026-10-24, verified live on StaffOfHades/AegleReWrite#4. Supersedes the spec layout of [Worktree isolation](./0006-worktree-isolation.md).

## Goal

Working spec documents are scratch for one run's agents and never reach the branch, the remote or the MR.
What lasts is one short summary per feature, reviewed and merged with the code.

## Decisions

DECIDED: working specs live in the run worktree at specs/NNNN-slug/, beside the change they describe; --no-worktree runs keep them in the checkout.
DECIDED: the project never tracks them — one exact-path line per run goes into .git/info/exclude.
DECIDED: each working spec folder is its own git repo, so the audit trail holds for spec writes; audit.log is ignored inside it.
DECIDED: the checkpoint hook commits each write to the repository that owns it, and only that file — a concurrent human edit is never swept in.
DECIDED: code-written spec files commit on write, so anything uncommitted at a stage boundary is a human edit, committed as human and announced to the next stage with its diff capped at 4000 characters.
DECIDED: the merge-request stage writes specs/NNNN-slug.md and merge-request.md, with Read and Write only.
DECIDED: push and MR create-or-update move into deterministic code (src/publish.ts); the push is never forced, and a rejected push records PUSH-SKIPPED.
DECIDED: earlier runs migrate on resume in one commit; history is never rewritten.
DECIDED: path comparisons canonicalize with realpath — macOS reports /private/var where devpipe holds /var.

## Untested

glab and Bitbucket MR creation; the human-edit notice across a real halt.
