---
type: feature-summary
title: Solution stage
description: A stage between research and implement generates up to four archetype solutions behind a build verdict, then decides one or halts for the human to choose.
tags: [solution-stage, archetypes, decision-gate]
sources:
  - "#13"
---

# Solution stage

Full spec: #13. Shipped 2026-07-15, verified live (four-eval harness pass, $2.89).

## Goal

Force genuinely divergent alternatives where one pass produces a blended design, and make the solution
choice an explicit recorded decision instead of an implement-stage side effect.

## Decisions

DECIDED: solution.md opens with a build verdict; challenging the premise is an OPEN: line that halts the run.
DECIDED: up to four archetypes, each a strict priority ordering — quick-and-dirty, robust, cheap-and-efficient, status-quo; a converging archetype gets a one-line note, never a padded variant.
DECIDED: each archetype lists the acceptance criteria it cannot satisfy; one no archetype satisfies becomes an OPEN: line.
DECIDED: convergence or a dominant archetype yields a DECIDED: solution line; genuine divergence on an unranked axis halts for the human.
DECIDED: archetype definitions live entirely in prompts/solution.md; code knows only the artifact, the OPEN gate and the DECIDED: solution check.
DECIDED: trivial-tier runs skip the stage — code writes a status-quo stub, zero tokens.
DECIDED: plan narrows to pure requirements, so the same decision is not made twice.
DECIDED: review checks divergence from the decided solution, never enforcement; a departure needs recorded reasoning.
DECIDED: implement's running log is renamed implementation-notes.md; plan.md is reserved for the TDD stage's outline (#14).
DECIDED: no NEEDS-WEB edge from solution in v1 — web needs belong upstream in research.

## Not yet exercised

An interactive solution session in a real terminal; a run whose archetypes converge to a hybrid.
