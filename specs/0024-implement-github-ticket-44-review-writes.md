---
type: feature-summary
title: Review priority map for the human reviewer
description: The review stage writes four tier files and a coverage map that place each changed file by the depth of check it needs, with halts on an oversized tier 1 and a print-only completeness check.
tags: [review, reviewer, review-map, evals, spec-format]
generated:
  by: devpipe/merge-request
  at: "2026-11-28T02:54:44.346Z"
sources:
  - "#44"
---

# Review priority map for the human reviewer

## Goal

Point the human's reading time at the changed code. The review stage writes four tier files (must review, verify the assumption, read and believed safe, safe to skip) and a coverage map of acceptance criteria beside review.md, which keeps the findings and the VERDICT. The same instruction serves in-pipeline and standalone `devpipe review`. Implements GitHub #44.

## Decisions

DECIDED: keep all four tiers — the ticket defines four; folding tier 3 into tier 2 waits for post-ship measurement.
DECIDED: one file per tier plus a coverage file, not one map — each file stays under the 120-line spec cap.
DECIDED: changed files come from `git diff --name-only -M -z` — a rename places its new path, a deletion its old path, NUL separation keeps odd paths intact.
DECIDED: a deleted file must be placed — a deletion is an irreversible change, so every changed file is covered.
DECIDED: a path matches only as a whole backticked token — a substring match would place ab.ts when only b.ts was listed.
DECIDED: the tier 1 cap and the oversize check halt an in-pipeline run in code — halts live in TypeScript, superseding the ticket's "code never branches on the map".
DECIDED: the map halts run after the VERDICT gate and before the REQUEST_CHANGES edge — the human decides before another implement round is spent.
DECIDED: a missing tier 1 file halts at review; five or more tier 1 entries or a map file over 120 lines halt for next steps; other missing files only print.
DECIDED: standalone review never halts — it prepends a devpipe note naming the condition, since the human is already the next step.
DECIDED: each review round retires review.md and its map together under one round number — a stale map never describes a newer diff.
DECIDED: weak or missing tests flagged in the coverage map are also findings in review.md — review.md stays the complete findings list.
DECIDED: the completeness check is print-only in both modes — unplaced files, files repeated without line ranges, missing map files; a clean map prints a single line.
DECIDED: `--post` publishes review.md followed by the map files; a body over the 65,536 UTF-16-unit cap is refused and reported, never truncated.
DECIDED: the merge-request description names tier 1 and 2 areas as places to look and never copies entries.
DECIDED: no new marker line and no format rule change — map files join the existing lint lists; specFormatVersion stays 2.
DECIDED: a pure rename with no references to the old path left in the repo is tier 4 — outside links are never checkable from the diff, and the reviewer put one in tier 2 under "unsure, go higher".
DECIDED: the spec-authoring skill bans a marker word opening a line or bullet as a label — the reviewer wrote `- DECIDED … honoured` compliance bullets that the lint flags; the lint rule is unchanged.
DECIDED: the rename eval asks for the rename in requirements and accepts tier 2 or 4 — an unrequested rename is rightly tier 1 scope creep, and tier 2 is a cautious miss, not a wrong one.

## Chosen solution

Status-quo over a dedicated module and quick-and-dirty. Flat files beside review.md reuse the existing retirement function, lint lists and check-command eval scoring, with one gate helper called by both review ends. Why: every acceptance criterion is met with existing seams, and there is no schema change or new dependency. A dedicated module with split posting and run-log tier counts answered no criterion; quick-and-dirty broke the round-suffix and whole-token decisions.

## Deferred and follow-ups

- Nested layouts the prompt does not ask for can count low: questions nested under a labelled file item, or a labelled directory over full paths (its files print as unplaced). The prompt asks for flat lists.
- An oversized tier 3 or 4 on a large diff asks the human; no directory grouping is defined.
- Post-ship measurement is not built: no per-tier counts are logged, so owner comments and later bugs cannot yet be tied to tiers.
- Out of scope: split posting for oversized bodies, inline per-line comments (see [standalone review](./0012-standalone-review.md)), and the #40 closing-reference guarantee.

## Verification

- Unit, 2026-11-27: `npm test` 196 pass, 0 fail. The new tests cover each placement case (complete, one uncovered, rename, deletion, split by range, duplicate without ranges, empty tier, missing map file) through real git, the halts and their resume commands, retirement, the standalone note and post assembly.
- Live, 2026-11-28: full eval suite 15 of 16 pass ($3.67), including `merge-request-names-review-areas` and every existing expectedVerdict eval; the one failure, `review-map-tiers-weak-test`, put the unrequested rename in tier 1.
- Live, 2026-11-28, after the rename rule, eval fixture fix and skill rule: `review-map-tiers-weak-test`, `halt-on-weakened-tests` and `review-lint-clean-on-correct-clamp` (twice) pass; that lint eval had failed 2 of 2 on `- DECIDED` label bullets before the skill rule.
- Not run live: `review-map-tiers-weak-test` on the pre-change prompt (expected to fail, no tier files). Plan, solution and implement evals not re-run since the skill rule.
- Not run live: standalone review on a scratch PR and `--post` to a real forge.

Related: [spec format lint](./0020-stop-spec-format-drift-every-spec-writin.md) and [solution stage](./0010-solution-stage.md) define the seams this change reuses.
