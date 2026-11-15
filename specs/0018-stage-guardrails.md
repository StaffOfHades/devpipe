---
type: feature-summary
title: Stage guardrails
description: A PreToolUse deny list and per-stage write scope in code, tools-list schema restriction, turn caps, a per-run base commit and a marker-anchored verdict.
tags: [guardrails, security, write-scope, hooks]
sources:
  - "#21"
---

# Stage guardrails

Full spec: #21. Shipped 2026-10-29 (unit suite + one smoke call).

## Goal

Every stage ran under the target repo's settings and nothing else. devpipe needs its own invariants, the same
on every repo, plus per-stage write scope the tool allowlist is too coarse to express.

## Decisions

DECIDED: guardrails are a PreToolUse hook in code (src/guardrails.ts), applied on top of the repo's own settings and never loosening them.
DECIDED: Bash is bounded by a shallow deny list — git push, network clients, forge write verbs, rm outside the worktree, shell writes to protected files; the worktree stays the isolation boundary.
DECIDED: Write and Edit are scoped per stage; spec-folder stages write only there, and implement owns only implementation-notes.md inside the spec folder.
DECIDED: .claude/settings*.json, .claude/hooks, .devpipe.json and .git are unwritable everywhere; .claude/skills stays writable.
DECIDED: every query passes tools as the allowed tools plus Skill — allowedTools only pre-approves, while tools removes the other schemas from context.
DECIDED: spec-writing stages get Edit and fold changes in place; the reviewer reports but never fixes, enforced by write scope.
DECIDED: headless turn caps are 2 to 3 times the run log's largest count; interactive sessions are uncapped.
DECIDED: the run base is BASE-COMMIT: in base-commit.md — the shared pipeline-start tag clobbered concurrent runs.
DECIDED: the review verdict is read only from lines starting with VERDICT:.
DECIDED: claude-context spawns only when MILVUS_ADDRESS is set.

## Later changes

- The deny list splits on newlines and shell separators, and non-owning stages are refused repository writes (#3).
- What a non-owning stage leaves in the worktree is set aside in the spec folder and the tree restored (#3).
