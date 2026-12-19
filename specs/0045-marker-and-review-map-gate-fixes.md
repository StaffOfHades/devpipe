---
type: feature-summary
title: Marker and review map gates read the shapes they missed
description: Verdict lines, open questions and tier 1 entries written in five markdown shapes the parsers skipped are now read, so the gates no longer fail open on them.
tags: [fix, gates, spec-format, review-map]
generated:
  by: claude-code
  at: "2026-12-18T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/78"
---

# Marker and review map gates read the shapes they missed

Builds on [Spec format and tdd files split by concern](./0044-spec-format-and-tdd-split.md).

## Goal

The code review of the 0044 split found five shapes, all older than the split, on which a gate read less than the document said: three in `specMarkers.ts`, two in `reviewMap.ts`. Each could let a run continue past a REQUEST_CHANGES, an open question or a tier 1 over its cap. Written by hand in a Claude Code session: no spec issue, no working spec folder.

## Decisions

DECIDED: the verdict pattern reads every decoration `markerLinePattern` does — numbering, checkboxes, headings, emphasis on either side of the colon and around the verdict word. `**VERDICT:** REQUEST_CHANGES` read as no verdict, and lost to a plain APPROVE line in the same file.
DECIDED: a verdict line that names REQUEST_CHANGES anywhere after the marker is REQUEST_CHANGES — the rule that it wins across lines, applied within one. Chosen over reading it as no verdict: the invariant already says which one wins.
DECIDED: marker decoration adds heading hashes (one to six) and task-list checkboxes, for every gate marker and for the lint, which shares the pattern. A ticked box is still open until a DECIDED: line answers it — the box is not the resolution convention.
DECIDED: `specFormatVersion` is 4 — the set of lines read as markers changed; archived runs keep the version they were written under. The spec-authoring skill is unchanged: it never taught these shapes, the parser only stops missing them.
DECIDED: in a tier file that has a list, table data rows and backticked headings whose section holds no list item are entries beside the list's. Other prose is not: a list item's wrapped line can carry a backtick, and a heading over a list is the list's title.
DECIDED: a list item whose backticked token is a word, not a path (no slash, no extension), is a group heading when items nested in it name files; those files are the entries. A file entry's nested files stay sub-detail, as the existing tests fix.

## Accepted costs

- A verdict line mentioning REQUEST_CHANGES after APPROVE in passing costs one review round.
- `## OPEN` with no colon is now a print-only malformed-marker lint line (one archived run has it).
- Path shape is a heuristic: `Makefile` reads as a word, `options.retries` as a file.

## Verification

- 2026-12-18, unit: `npm test` green, 473 pass, 0 fail. Five new tests, one per bug, each failing on the source before the change (run against it) and passing after.

## Untested

- 2026-12-18: no run has executed on this branch — none of the five shapes has reached a gate in a real run.
