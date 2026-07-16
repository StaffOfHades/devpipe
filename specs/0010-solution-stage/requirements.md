# 0010 — Solution stage

## Goal

A solutioning stage between research and implement: generate up to four archetype
solutions from the requirements plus code research, then either recommend one (and
proceed) or halt for the human to choose. Forces genuinely divergent alternatives
where a single pass produces one blended design; makes solution choice an explicit
recorded decision instead of an implement-stage side effect.

## Acceptance criteria

- AC-1: new pipeline node `solution` between research and implement in the
  transition table (src/pipeline.ts); validate and review edges unchanged;
  `--stages solution` and `--from solution` work like any node.
- AC-2: solution.md opens with a build verdict: either confirmation the work is
  worth building, or an OPEN: line challenging the premise (existing feature
  already covers it, buy beats build, requirement wrong) — halting the run via
  the existing OPEN gate.
- AC-3: up to four archetype sections with fixed slugs — quick-and-dirty, robust,
  cheap-and-efficient, status-quo — each defined by its priority ordering:
  delivery speed above all; correctness and code quality above all (cost no
  object); total cost of ownership above all; consistency and reversibility
  above all (extend, never re-architect). An archetype that converges with
  another gets a one-line "converges with <slug>" note, never a padded variant.
- AC-4: each archetype section lists the acceptance criteria it cannot satisfy.
  A requirement no archetype satisfies becomes an OPEN: line — existing gate
  halts the run.
- AC-5: decision rule — convergence or a dominant archetype yields
  `DECIDED: solution <slug-or-hybrid> — <why>` and the pipeline proceeds;
  genuine divergence on an axis the requirements do not rank yields an OPEN:
  line asking for the choice, halting the run. Hybrid and sequenced
  recommendations ("quick-and-dirty now, migration path to robust") are valid
  DECIDED values.
- AC-6: interactive by default like plan (specs/0003 pattern): in a TTY the
  divergence choice is resolved in-session; headless, divergence halts and the
  human edits solution.md then resumes with --from implement.
- AC-7: trivial-tier runs skip the stage: deterministic pipeline code writes a
  stub solution.md containing `DECIDED: solution status-quo — trivial tier
  auto-select`; no tokens spent.
- AC-8: implement's prompt directs it to read solution.md and build the DECIDED
  solution; merge-request reads solution.md when present.
- AC-9: router table (src/router.ts) gains the solution row: skipped / sonnet /
  opus for trivial / standard / deep.
- AC-10: one new eval: a task instructed to produce divergent solutions expects
  `halt: open questions`; existing completion evals still pass with the new
  node in the path.
- AC-11: the review prompt checks divergence, never enforcement: the
  implementation either follows the DECIDED solution or the implementation
  notes record why it departed; departure without recorded reasoning is a
  finding, deliberate departure with rationale is not.
- AC-12: plan narrows to pure requirements — its prompts stop proposing an
  approach; solutioning is this stage's territory (the same decision must not
  be made twice).
- AC-13: implement's running log renames to implementation-notes.md; plan.md
  is reserved for the upfront implementation outline (specs/0011); review,
  merge-request, and the spec-authoring skill follow the rename.

## Constraints

- No new marker types: premise challenge, unsatisfiable requirements, and
  divergence all reuse OPEN:; the choice is a DECIDED: line — specs/0001 gate
  machinery unchanged, and the OPEN gate must inspect solution.md.
- Tools mirror plan: Read, Glob, Grep, Write — research.md already carries the
  code references; no Bash, no Edit.
- System prompt at prompts/solution.md (specs/0007); archetype definitions live
  in the prompt, not code.
- solution.md is a spec document: spec-authoring rules apply, 120-line cap.
- The trivial-tier stub is pipeline code, not a stage invocation — token
  efficiency is first-class.

## Out of scope

- TDD/test-outline stage — next spec; solution.md is its input.
- Reordering plan/research — the stage slots into the existing sequence.
- Dollar-quantified cost estimates per archetype — priorities, not accounting.
- Implement switching archetypes mid-run; a failed implement retries the
  DECIDED solution (escalation ladder unchanged).

## Open questions

OPEN: should review check that the implementation honored the DECIDED
archetype's priorities (e.g. status-quo chosen but the diff re-architects) —
one prompt line, or scope creep on the reviewer?
DECIDED: review checks divergence, never enforces — expected-vs-actual drift
without recorded reasoning is a finding; deliberate departure with rationale
in plan.md is not (AC-11).
OPEN: may the solution stage emit NEEDS-WEB: (library comparisons serve
cheap-and-efficient), with the same 1-re-entry cap as plan/research, or is
pre-solution web research strictly the research stage's territory?
DECIDED: no NEEDS-WEB: edge from solution in v1 — web needs belong upstream in
research; if solutioning proves repeatedly blocked on missing external facts,
revisit by either looping back through research or hoisting the edge to
solution on request, chosen after observing real runs.
