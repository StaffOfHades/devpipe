---
type: feature-summary
title: TDD stage between solution and implement
description: Adds a tdd node that writes marked failing tests and a plan.md outline before implement; code confirms red, unmarks the tests, and validate rejects leftover markers.
tags: [tdd, pipeline, validation, test-first, stages]
generated:
  by: devpipe/merge-request
  at: "2026-11-29T00:55:48.900Z"
sources:
  - "#14"
---

# TDD stage between solution and implement

## Goal

Implement's job becomes making tests pass, not writing its own. On standard and deep runs a tdd node runs after solution and before implement, writing failing tests and plan.md. plan.md maps every acceptance criterion to a test or a one-line untestable reason, and every test to an outline step. Trivial runs skip tdd in code. Ticket: GitHub #14.

## Decisions

DECIDED: node and artifact named tdd and plan.md — the name the solution stage reserved.
DECIDED: tdd runs by router tier with no flag or config key — the tier already rates how much test-first work pays off.
DECIDED: tests carry each framework's expected-failure marker while their bodies still run — a real failure stays visible.
DECIDED: code confirms red and removes the markers, never implement — placeholder replacement then needs no test edit.
DECIDED: placeholders carry devpipe_tdd_stub in the file name and load production code lazily at its real path — no test imports a token path.
DECIDED: the file record is tdd's checkpoint commits — no new marker line, so specFormatVersion stays 2.
DECIDED: worktree write scope is a code predicate over test names, spec folders and test-file endings — guardrails refuse any other path.
DECIDED: a tdd test that passes before implement halts — a todo that passes is silent success on node:test, so results are read, not reporter text.
DECIDED: no validation commands, no supported framework, or no unit-testable behavior halts at tdd — the human decides.
DECIDED: implement may edit a tdd test only with a recorded reason in its notes, which review checks.
DECIDED: tdd runs on opus at standard and deep — upward bias, since its tests become implement's gate.

## Chosen solution and why

The hybrid. The status-quo design (red check at implement's entry, a code unmark commit, validate's leftover check) meets every criterion by extending validate's shape. Line-level attribution was added because tdd may add tests to existing test files, so every check reads only the lines tdd wrote. A node:test event reporter and RSpec JSON results give per-test proof on the two runners that allow it without changing the target's test command. A separate red node and a print-only cross-check were left as follow-ups: they roughly doubled the code.

## Deferred

- jest and vitest per-test red proof: today exit 0 plus one non-zero rerun after unmark, which proves one collected test, not each.
- A separate red node, and a print-only cross-check of implement's recorded edits to tdd files.
- RSpec red-check hardening: refuse skip calls and skip metadata on tdd Ruby lines, and read exception messages so a failing before hook is not reported as a pass.
- Stages self-lint marker line starts before ending (the approval half shipped in PR #54, below).
- Runs halted before this change and resumed at research or solution now meet tdd like new runs.
- GitLab, Bitbucket and Jira targets, and minitest, are outside v1.

## Follow-up: wrapped marker lines (PR #54, 2026-11-28)

The 2026-11-28 solution session hard-wrapped a sentence so `OPEN:` began a line; the gate counted it and approval was refused without naming the line.

- Gates unchanged and still fail closed; no format bump. `locateUnresolvedMarkerLines` adds line number, text and a wrapped-sentence flag beside `extractUnresolvedMarkerLines`.
- The interactive open list and every OPEN: halt print `file:line`, plus a hint when the line looks like a wrapped sentence.
- The print-only lint reports a marker starting inside a wrapped sentence instead of a false malformed marker line.
- The red check's unmarked run prints as an expected failure, not `✗ FAIL`.
- Verified by unit test only: npm test 232/232, `test/wrappedMarkers.test.mjs` reproduces the incident document. The hint in a real interactive session is unverified (AGENTS.md).

## Verification

- npm test: 227 pass, 0 fail at the final review round. The unit suite is free.
- The node:test reporter and red check ran against node:test on Node 24.19 only. jest, vitest and RSpec were exercised through a fake runner, including the RSpec JSON path.
- Live 2026-11-28, full eval suite on this branch ($3.40, 16/16 pass): tdd-writes-marked-failing-tests passed; add-average-function ran tdd inside a full standard-tier pipeline on Node 26.12, where the red check confirmed 8 marked tests red under npm test, removed the markers, and implement made them pass.
- Not run live: tdd-writes-marked-failing-tests shown failing without the stage, the interactive tdd session, and its halts.
- Unverified details (reporter flags under npm test, vitest import of a missing file, RSpec pending_message values taken from RSpec's source) are listed under Currently unverified in AGENTS.md.
