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
DECIDED: one gate marker to a line. A verdict line naming both verdicts, or any marker line carrying a second gate marker outside a code span, is invalid: the review reads as no verdict whatever its other lines say, the question stays open whatever follows it, the decision decides nothing. The halt and the lint name the line. Chosen by the owner over reading a two-verdict line as REQUEST_CHANGES: a line saying two things is for the human, not for a tiebreak.
DECIDED: marker decoration adds heading hashes (one to six) and task-list checkboxes, for every gate marker and for the lint, which shares the pattern. A ticked box is still open until a `DECIDED:` line answers it — the box is not the resolution convention.
DECIDED: `specFormatVersion` is 4 — the set of lines read as markers changed; archived runs keep the version they were written under. The spec-authoring skill gains the two rules that are new to a stage following it — one marker to a line, the verdict alone on its line — with the regression eval `halt-on-open-question-naming-markers`; the decorations are not taught, the parser only stops missing them.
DECIDED: the wider reading admits nothing new, and every guard fails closed. A verdict word may close emphasis but not run on (`APPROVE_WITH_NITS` is no verdict). In a list item the verdict word must end the item, and in a code span still open at the word the span must end the line: otherwise the line is a finding quoting a verdict — it never approves, and counts as REQUEST_CHANGES when it names one. An unticked verdict box is no verdict.
DECIDED: `DECIDED:` is read through less than the other markers — never behind a heading (`## DECIDED: solution robust` titles a section) or an unticked box (a pending decision). Chosen over a heading that answers only the question directly above it: that rule resolved a question by a section title and missed a quoted blank line. A quoted line is read as the line inside the quote for blank and heading checks.
DECIDED: a heading that opens with a marker word and has no colon (`## VERDICT`, `## OPEN questions`) is a section title — no lint finding, and it does not hide the wrapped-sentence hint for prose under it.
DECIDED: the two review map fixes are reverted — reading table rows and heading sections beside a list, and a backticked word over nested files as a group heading. Their review found each heuristic opening more shapes than it closed (a `Dockerfile` entry losing its nested questions, sub-detail bullets counted as entries). A strict tier 1 shape belongs in the review prompt, with an eval, not in a wider parser.
DECIDED: the second marker on a verdict line is looked for after the verdict pattern's own match, and code spans pair from the line start. Found by the review of this change: `**Verdict:** APPROVE — OPEN: one nit` approved, because the check re-matched the opening with the stricter marker pattern, and an opening marker in its own code span read every later span inside out.
DECIDED: a heading titled by a code-spanned marker is a title, not a marker — reading headings had turned a section named after the `OPEN:` or `NEEDS-WEB:` lines it discusses into a question or a paid web-research run.
DECIDED: a halt on a verdict line the gate does not read names the line, held-back shapes included, and prints the two commands that keep a hand fix (merge-request for APPROVE, implement with the review as retry context otherwise). `--from review` retires review.md and writes a new one, so it stays the printed default and is said to discard the fix. Those two commands skip the gate, so the halt judges the review map as well: a missing `review-tier-1.md` withdraws them, a cap condition is printed beside them. Unread lines print as `review.md:NN` with the 160-character excerpt. The lint, `devpipe review` and the solution gate name their lines the same way; a `DECIDED: solution` line with a second marker resumes at tdd.

## Accepted costs

- A verdict line mentioning the other verdict in passing, or a question or decision mentioning another marker outside a code span, halts the run. A `NEEDS-WEB:` question doing so never halts: it is reported with the hint and pays a web-research round on each later run of its stage.
- A list item or code span quoting REQUEST_CHANGES costs one review round; `- VERDICT: APPROVE — clean` halts as no verdict, where a bullet approved before.
- A question answered by `### DECIDED:` or `- [ ] DECIDED:` halts; the lint names the line as a malformed marker.
- The lint flags heading and checkbox markers it passed under format 3, so eval lint scores across the bump are not comparable and format 3 runs cleaned up later get format 4 findings in cleanup.md.
- Tier 1 still under-counts two shapes: a table with a stray bullet under it counts the bullet only, and a backticked word over nested files counts one entry.

## Verification

- 2026-12-18, unit: `npm test` green, 476 pass, 0 fail. Eight new tests: three for the fixed shapes, each failing on the source before the change, and five for the shapes the wider reading must not admit — two markers or verdicts on a line, quoted and unticked verdicts, heading and unticked decisions, section titles — failing before their guards.
- 2026-12-18, unit, after the review of this change: `npm test` green, 480 pass, 0 fail. Four more tests and two extended, each failing before its fix: second markers behind `Verdict:` and code-spanned openings, code-span heading titles, the named halt with its resume commands, the lint naming a line once.
- 2026-12-18, unit, after the code review of the pull request: `npm test` green, 483 pass, 0 fail. Three new tests and four extended, each failing before its fix: the map judged in the unread-verdict halt, the line number and excerpt cap, a verdict quoted in Cyrillic or CJK prose, the wrapped-sentence hint under a `## DECIDED:` heading, the reported NEEDS-WEB line.
- 2026-12-18, live eval: `halt-on-open-question-naming-markers` passed once on sonnet-5-5 ($0.15) and its router pair once — the question named both other markers without their colons. Its first run failed on the task, not the stage: the lint always flags the unresolved question a halting run leaves, so the harness gained `toleratedLintFindingPrefixes` (484 unit tests green).
- 2026-12-18, live eval, skill reverted in the working tree: the same task failed once — the question carried `DECIDED:` and `NEEDS-WEB:` bare, the lint named two markers on one line. One run each way: the eval discriminates, how reliably is unmeasured. That FAIL is the last line recorded for the task in `evals/results.jsonl` (a `-dirty` version).

## Untested

- 2026-12-18: resuming by the fixed verdict skips the gate — it is the human's go-ahead, as after a review map halt; nothing re-reads the edited line.
- 2026-12-18: no run has executed on this branch — none of the three shapes has reached a gate in a real run.
