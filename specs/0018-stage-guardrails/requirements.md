# 0018 — Stage guardrails

Landed 2026-10-29 with two correctness fixes found in the same harness review:
the shared `pipeline-start` tag replaced by a base commit recorded per run, and
the review verdict anchored to a marker line. Enforcement that lived only in
prompts (reviewer never fixes, no agent push) becomes code.

## Goal

Every stage runs under the target repo's `.claude/settings.json` and nothing
else: a repo without deny rules lets an agent push, edit its own permissions,
or rewrite the validation commands the validate gate trusts. devpipe needs its
own invariants, the same on every repo, and per-stage write scope that the
tool allowlist is too coarse to express.

## Acceptance criteria

- AC-1 A `git push` (any form), network client, forge write verb, `rm` outside
  the worktree, or shell write to `.claude/settings*` / `.devpipe.json` from
  any stage is denied before it runs, with a reason the model reads.
- AC-2 Write/Edit from plan, research, solution, review, web-research and
  tickets land only inside the spec folder; merge-request may add the one
  summary file; implement may write anywhere in the worktree except the spec
  folder, where only implementation-notes.md is its own.
- AC-3 `.claude/`, `.devpipe.json` and `.git` are unwritable by every stage
  through every tool.
- AC-4 Each headless stage has a turn cap; hitting it is reported and the
  stage's gate decides what happens next.
- AC-5 Built-in tools a stage does not list are absent from its context.
- AC-6 Spec-writing stages fold adjustments in with Edit, not a whole-file
  Write, and the interactive prompts say so.

## Decisions

DECIDED: guardrails are a PreToolUse hook in code (src/guardrails.ts, wired by
src/hooks.ts:buildStageHooks), not settings deny rules — the SDK documents
`disallowedTools` as tool names, path scope needs argument inspection, and
principle 4 puts policy in TypeScript. The repo's own settings still apply
first; devpipe never loosens them.

DECIDED: Bash is bounded by a deny list, not path-scoped — shallow parsing of
pipeline/list segments catches what an agent does on purpose or by habit; the
worktree remains the isolation boundary. Forge CLIs keep read verbs (view,
list, status, diff, api without a method or body) because research uses them.

DECIDED: the reviewer gets Edit and keeps Write, both scoped to the spec
folder by the hook — "reports, never fixes" is now a code guarantee, and Edit
on review.md costs tens of output tokens where a rewrite costs over a thousand.

DECIDED: every spec-writing stage gets Edit for the same reason; interactive
and retry prompts say "edit in place". Measure the delta in the run log
(numTurns, costUsd per stage) before judging the resolve_open_question tool
idea — it buys gate-format certainty, not tokens.

DECIDED: `tools: [...allowedTools, "Skill"]` is passed on every query —
`allowedTools` only pre-approves (SDK 0.3.310 docs); `tools` is what removes
the other schemas, including Agent, from context. Skill stays so the bundled
skills load.

DECIDED: turn caps are 2–3× the largest count the run log has recorded per
stage (implement 250, research/review/web-research 80, tickets 60, plan and
solution 50, merge-request 40) — a runaway guard, not a budget. Interactive
sessions are uncapped: the human is the cap. A capped stage falls through to
its gate; the printed `stage ended early: error_max_turns` explains the halt.

DECIDED: the run base is `BASE-COMMIT: <sha>` in the spec folder's
base-commit.md, written at run start and handed to the reviewer in its prompt.
Tags are shared across worktrees, so two concurrent runs clobbered each
other's `pipeline-start`. A resumed pre-0018 run adopts its tag once; the
halt-on-weakened-tests eval still seeds the tag and exercises that path.

DECIDED: `reviewVerdict` reads only lines that start with `VERDICT:` (leading
markdown decoration tolerated); a verdict quoted inside a finding no longer
flips the gate. REQUEST_CHANGES still wins when both appear.

DECIDED (2026-10-30, supersedes AC-3's `.claude/` wording): only
`.claude/settings*.json` and `.claude/hooks` are protected; `.claude/skills` stays
writable because skills are durable assets a run may improve — devpipe working
on itself must be able to edit them — and a skill cannot widen what `tools:`
and the hook deny. src/guardrails.ts:protectedPathReason.

DECIDED: claude-context spawns only when MILVUS_ADDRESS is set — it had been
started through npx on every research stage since July to fail its first call.

## Out of scope

- Network allowlists and a real sandbox (SDK `sandbox` option): the deny list
  stops habitual escapes; a sandbox is a separate decision with its own costs.
- A cost cap per stage (`maxBudgetUsd` exists in the SDK): deferred until the
  run log shows turn caps are not enough.
- Lessons extraction from `human: edit` commits and verdicts (roadmap 17/19).

## Verification

Unit suite: test/guardrails.test.mjs (deny list, write scope per stage,
protected paths, hook output shape), test/pipeline.test.mjs (verdict
anchoring, base-commit parsing). Live: see CLAUDE.md known issues for the
one-call smoke test of schema removal and the deny path.
