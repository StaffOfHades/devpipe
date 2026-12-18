---
type: feature-summary
title: One gate table for both loops
description: The transition loop and a --stages list read each node's entry and exit gates, its NEEDS-WEB document and its next node from one table instead of two parallel copies.
tags: [refactor, pipeline, gates]
generated:
  by: claude-code
  at: "2026-12-17T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/72"
---

# One gate table for both loops

Builds on [One agent session seam](./0038-agent-session-seam.md).

## Goal

"`--stages` runs keep the same gates" held because two loops spelled the same node-by-node conditionals and happened to agree. Step 3 of the module split, and the only one that restructures logic: each gate is named once, in a table both loops read. Written by hand in a Claude Code session: no spec issue, no working spec folder. No behavior change intended.

## Decisions

DECIDED: `nodeGates` in `src/pipeline.ts` maps a node to its entry and exit gate; `nodeEntryHaltDecision` and `nodeExitHaltDecision` are the only readers, called once by each loop.
DECIDED: plan's open-question halt is a gate like the others (`planExitHaltDecision`, resume at research) — it was inline in both loops.
DECIDED: the exit gate is read after the node's NEEDS-WEB round in both loops, as before — a question web-research answered never halts.
DECIDED: `unansweredWebQuestions` names the two documents that may ask (requirements.md for plan, research.md for research) once; the loops keep their own rounds — the full loop re-enters the node with a retry context, a `--stages` list re-runs it directly.
DECIDED: `nodeAfter` is the edge a node leaves by once its gates pass, and the edge a skipped node leaves by — the full loop's chain of conditionals becomes one lookup.
DECIDED: review's gate stays `reviewGateBeforeVerdictEdge` and validate stays `runValidationNode`, already shared; what follows them is each loop's own edge (retry and escalate, or halt), so they are not table rows.
DECIDED: the six gate functions keep their names and exports — their tests are unchanged.
DECIDED: a test reads every file under `src/` and fails when a gate function is named outside its definition, an import and the table — the invariant is the table being the only caller, wherever step 4 moves it.
DECIDED: a skipped node with no `nodeAfter` entry throws instead of staying on the node — unreachable today (solution and tdd both have one), loud if the skip list grows.

## Deferred

- The table stays in `src/pipeline.ts`; it moves to its own file with the gate functions in step 4.
- Steps 4 to 7: `src/pipeline.ts` split into folders, a shared standalone-stage runner, the folder layout with a layer test, the optional specFormat and tdd splits.

## Verification

- 2026-12-17, unit: `npm test` green, 464 pass, 0 fail — two new tests, the existing full-loop and `--stages` runs through the fake CLI unchanged.
- Not verified live: no run has executed on this branch.
