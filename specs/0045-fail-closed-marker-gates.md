---
type: feature-summary
title: Marker gates read the halting side wider
description: A decorated or shared-line REQUEST_CHANGES and a question under a heading or checkbox now stop a run; nothing new passes a gate.
tags: [fix, gates, spec-format, markers]
generated:
  by: claude-code
  at: "2026-12-19T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/78"
---

# Marker gates read the halting side wider

Builds on [Spec format and tdd files split by concern](./0044-spec-format-and-tdd-split.md).

## Goal

Three shapes let a run past a gate that the document said should stop it. Written by hand in a Claude Code session: no spec issue, no working spec folder. Replaces the closed pull request named in `sources:`, which fixed the same three by reading every marker wider and then spent four review rounds closing what the wider reading let through.

- `**VERDICT:** REQUEST_CHANGES`, `1. VERDICT: REQUEST_CHANGES` and `VERDICT: **REQUEST_CHANGES**` read as no verdict, and lost to a plain `VERDICT: APPROVE` in the same file.
- `VERDICT: APPROVE or REQUEST_CHANGES` read as APPROVE.
- `### OPEN: …` and `- [ ] OPEN: …` were prose to the gate.

## Decisions

DECIDED: only the halting side of a gate is read wider — a shape that stops a run may be loose, a shape that lets one through stays as strict as it was. This is the whole rule; it needs no second-marker, quoting or code-span handling.
DECIDED: a line that opens with `VERDICT:` (through bullets, numbering, a checkbox, emphasis on either side of the colon) and names REQUEST_CHANGES anywhere after it is REQUEST_CHANGES. APPROVE keeps the old pattern unchanged.
DECIDED: `locateUnresolvedMarkerLines` reads a question through heading hashes and task-list checkboxes, ticked or not, as well as the old decoration. The answering `DECIDED:` keeps the old decoration, so a `## DECIDED:` or a checkbox `DECIDED:` answers nothing.
DECIDED: `markerLinePattern`, the solution gate's `DECIDED: solution` read, the lint's malformed-marker check and `reviewMap.ts` are untouched.
DECIDED: `specFormatVersion` is 4 — the set of lines read as markers changed.
DECIDED: the spec-authoring skill and every prompt are unchanged, so no eval was added: the shapes the skill teaches read as before.

## Accepted costs

- The friction shapes stay: `**VERDICT:** APPROVE` and `1. VERDICT: APPROVE` read as no verdict and halt for a hand edit, as on master.
- A verdict line mentioning REQUEST_CHANGES in passing after APPROVE costs one review round; `devpipe review --post --formal` files it as request-changes.
- A `## OPEN:` or `## NEEDS-WEB:` section title with a colon is a question; the second starts a web-research round on each research run.
- The lint does not call the heading and checkbox shapes malformed; unanswered, they print as unresolved.

## Verification

- 2026-12-19, unit: `npm test`, 473 pass, 0 fail. Five new tests in `test/specification/failClosedMarkers.test.mjs`: the three fixed shapes, and two for what the wider reading must not admit (no new APPROVE, no verdict out of prose or a table cell, no answer from a heading or checkbox `DECIDED:`, no question from a colon-less heading).

## Untested

- 2026-12-19: no run has executed on this branch; none of the shapes has reached a gate live.
