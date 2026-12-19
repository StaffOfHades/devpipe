---
type: feature-summary
title: Marker gates read the shapes they missed
description: Verdict lines and open questions written in three markdown shapes the marker parser skipped are now read, so the gates no longer fail open on them.
tags: [fix, gates, spec-format]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/78"
---

# Marker gates read the shapes they missed

Builds on [Spec format and tdd files split by concern](./0044-spec-format-and-tdd-split.md).

## Goal

The code review of the 0044 split found five shapes, all older than the split, on which a gate read less than the document said: three in `specMarkers.ts`, two in `reviewMap.ts`. The three marker shapes, each of which could let a run continue past a REQUEST_CHANGES or an open question, are fixed here; the two review map shapes are not. Written by hand in a Claude Code session: no spec issue, no working spec folder.

## Decisions

DECIDED: the verdict pattern reads every decoration `markerLinePattern` does — numbering, checkboxes, headings, emphasis on either side of the colon and around the verdict word. `**VERDICT:** REQUEST_CHANGES` read as no verdict, and lost to a plain APPROVE line in the same file.
DECIDED: a verdict line that names REQUEST_CHANGES anywhere after the marker is REQUEST_CHANGES — the rule that it wins across lines, applied within one. Chosen over reading it as no verdict: the invariant already says which one wins.
DECIDED: marker decoration adds heading hashes (one to six) and task-list checkboxes, for every gate marker and for the lint, which shares the pattern. A ticked box is still open until a DECIDED: line answers it — the box is not the resolution convention.
DECIDED: `specFormatVersion` is 4 — the set of lines read as markers changed; archived runs keep the version they were written under. The spec-authoring skill is unchanged: it never taught these shapes, the parser only stops missing them.
DECIDED: the wider reading admits nothing new, and every guard fails closed. A verdict word may close emphasis but not run on (`APPROVE_WITH_NITS` is no verdict). In a list item the verdict word must end the item, and in a code span still open at the word the span must end the line: otherwise the line is a finding quoting a verdict — it never approves, and counts as REQUEST_CHANGES when it names one. An unticked verdict box is no verdict.
DECIDED: `DECIDED:` is read through less than the other markers — never behind a heading (`## DECIDED: solution robust` titles a section) or an unticked box (a pending decision). Chosen over a heading that answers only the question directly above it: that rule resolved a question by a section title and missed a quoted blank line. A quoted line is read as the line inside the quote for blank and heading checks.
DECIDED: a heading that opens with a marker word and has no colon (`## VERDICT`, `## OPEN questions`) is a section title — no lint finding, and it does not hide the wrapped-sentence hint for prose under it.
DECIDED: the two review map fixes are reverted — reading table rows and heading sections beside a list, and a backticked word over nested files as a group heading. Their review found each heuristic opening more shapes than it closed (a `Dockerfile` entry losing its nested questions, sub-detail bullets counted as entries). A strict tier 1 shape belongs in the review prompt, with an eval, not in a wider parser.

## Accepted costs

- A verdict line mentioning REQUEST_CHANGES after APPROVE in passing costs one review round.
- A list item or code span quoting REQUEST_CHANGES costs one review round; `- VERDICT: APPROVE — clean` halts as no verdict, where a bullet approved before.
- A question answered by `### DECIDED:` or `- [ ] DECIDED:` halts; the lint names the line as a malformed marker.
- The lint flags heading and checkbox markers it passed under format 3, so eval lint scores across the bump are not comparable and format 3 runs cleaned up later get format 4 findings in cleanup.md.
- Tier 1 still under-counts two shapes: a table with a stray bullet under it counts the bullet only, and a backticked word over nested files counts one entry.

## Verification

- 2026-12-18, unit: `npm test` green, 475 pass, 0 fail. Seven new tests: three for the fixed shapes, each failing on the source before the change, and four for the shapes the wider reading must not admit — quoted and unticked verdicts, heading and unticked decisions, section titles — failing before their guards.

## Untested

- 2026-12-18: no run has executed on this branch — none of the three shapes has reached a gate in a real run.
