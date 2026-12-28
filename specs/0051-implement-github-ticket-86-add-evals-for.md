---
type: feature-summary
title: Evals for research, the NEEDS-WEB round, tickets and an implement retry
description: "Four new evals cover the stages none exercised — research, a full NEEDS-WEB round, the tickets entry and implement on its retry prompt — and the two evals with failed runs on record get a written cause. No prompt or skill changes."
tags: [evals, research, web-research, tickets, implement]
generated:
  by: claude-code
  at: "2026-12-27T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/issues/86"
---

# Evals for research, the NEEDS-WEB round, tickets and an implement retry

## Goal

Every agent stage has an eval that fails when the stage misbehaves, and the two evals with failed runs on record each have a cause. Tracked as GitHub #86.

## Decisions

DECIDED: finished by hand from plan's requirements.md — the run was interrupted during plan (owner, 2026-12-27). Plan's four recommendations are taken without the owner's answer; each is one line below, revert here if another answer is wanted.
DECIDED: the NEEDS-WEB eval runs the full round on the live web (ticket open question 1). A `--stages` run never halts on a first NEEDS-WEB: line, so an emission-only eval would need a seeded spent loop-back. Cost: a result that can fail because of the web.
DECIDED: the two diagnoses stay in this issue (open question 2) — the recorded runs already held both causes.
DECIDED: "fixed the day it failed" is the outcome for both flaky evals, recorded here with no prompt, check or open-items change. The ticket allowed only a change or an accepted rate; an accepted rate would describe a problem that is gone.
DECIDED: standalone `devpipe review` gets a recorded reason, not an eval (`docs/open-items.md`): three evals score the review stage, and a standalone one needs a stand-in forge and an `origin` remote.
DECIDED: implement's retry is expressed by one stage-task key, `retryContextFile`, valid only with `manualStages: ["implement"]` and a seeded spec folder. A `--stages` list that starts on implement honors a retry context and prints it back in its resume commands. The CLI changes with it (review, PR #91): `--retry-context` is taken with `--from implement` or such a list, needs `--spec`, and is refused on any other list, where it was accepted and ignored. Chosen over a `--from implement` eval with a cut-down transition table: that run pays for review and merge-request or needs three keys.
DECIDED: tickets is a fourth eval kind (`--kind tickets`) with a required pin and a `documentFile` under `evals/documents/`, copied into the fixture copy's `docs/`. `proposeTicketBreakdown` is the stage without the tracker check `devpipe tickets` makes first; `runStandaloneStage` takes the pin. No task text, so the rule tying stage task strings to router evals does not reach it.
DECIDED: the three new stage tasks reuse two existing router strings (clamp, divide by zero) and seed their own spec folders — no router eval added.
DECIDED: seeds are heredocs in `setupCommands`; the retry seed's tag `eval-seed` is what its test-diff check compares against.

## What changed

- `research-names-unlisted-files`: the clamp requirements plus a seeded by-name table of calculator functions and its test, neither named there; scored on line references for both.
- `needs-web-round-folds-answer`: a requirement that needs the first Node.js release documenting node:test as stable (20.0.0); scored on the traverse line in edges.md, a source URL and the release in web-research.md, and a DECIDED: line carrying it in research.md.
- `implement-retry-supersedes-decision`: a clamp that rounds, a failing test, notes holding that decision beside two sound ones, validation.md; scored on validate passing, untouched tests, both sound decisions kept, a new DECIDED: line and no account of attempts.
- `tickets-links-parent-and-related`: scored on two or more sections with bodies, a PARENT: naming an earlier section, RELATES: carrying #42, no CREATED: line.
- `seedEvalRepository` is exported, and a unit test seeds every committed stage and tickets task: setup must apply, and a task scored by checks alone must fail one before its stage ran.

## Flaky evals: causes

`summary-keeps-comment-decisions`, 21 recorded runs, 5 failed, all 2026-12-07 while 0031 was being built:
- 2 runs (e4aa65a) missed the phrase "restart": the open question was kept, reworded. Ended by 2463b1b — the task requires "corrupt", which only that question holds.
- 1 run (e4aa65a) at 72.8% with an invented question. Ended by 2463b1b — the prompt forbids questions of its own and aims for a third of the input.
- 2 runs (32e1d42, uncommitted prompt) at 67.4% and 66.5%: requiring all six sections made the model fill them with repeats. Ended by 8210727 — each fact appears once. The 9 runs since pass at 50% to 62%.
- `failedCheckCommands` is empty on all five: a summary eval fails in `summaryEvaluation`.

`review-map-tiers-weak-test`, 8 recorded runs, 2 failed, both 2026-11-28 at 6760185 while 0024 was being built: the same two checks, on where the docs rename is placed. The seeded rename was unrequested, so tier 1 was right; requested, the reviewer chose tier 2. Ended by 04ddd60 — the fixture requests the rename, the prompt puts a reference-free rename in tier 4, the check tolerates tier 2. The 6 runs since pass.

## Verification

Unit, macOS, Node 26.12.0, 2026-12-27: `npm run test:coverage` passes; new tests cover the two keys (valid, malformed, wrong kind), every committed seed, what each new check accepts and refuses on hand-written output, a pinned tracker-less tickets session and a `--stages implement` on its retry prompt (fake CLI).

Live, same day, 7e5e8b8: each new eval once, `eval --only <name>`, all four passed — tickets $0.17 (three tickets, two with PARENT:, #42 as RELATES:), research $0.19 (both seeded files by line, the registry named as a risk), implement retry $0.27 (one new DECIDED: line superseding the rounding one, both others kept), the NEEDS-WEB round $0.54 (research asked two questions, web-research answered 20.0.0 with nodejs.org sources, the retry resolved both).

Review feedback, 2026-12-28 (PR #91): one rule (`listedRunHonorsRetryContext`) decides the CLI check, the interpreter and the printed resume commands; the retry eval's new DECIDED: line must hold round or supersed; the NEEDS-WEB release check refuses a v20 docs URL, a date and a bare 20. The recorded passes predate the two tightened checks; the kept output of those runs passes them (checked by hand), and the retry eval passed again at 04c4b8f.

## Untested

- One passing sample per eval; none was shown failing without its stage or on a weakened prompt (`docs/open-items.md`).
- The AGENTS.md cost line adds the four new tasks' $1.16 to a 2026-11-29 figure for the older ones; no full harness run was made.
