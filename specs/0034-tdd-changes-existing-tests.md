---
type: feature-summary
title: TDD stage changes existing tests
description: The tdd stage may rewrite or delete an existing test when the requirements change what it asserts, under the same expected-failure marker and red check, and review is told which test files changed.
tags: [tdd, tests, red-check, review, prompts]
generated:
  by: claude-code
  at: "2026-12-17T05:41:05.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/65"
---

# TDD stage changes existing tests

Builds on [TDD stage between solution and implement](./0025-implement-github-ticket-14-0011-tdd-stag.md).

## Goal

tdd could only add tests. A requirement that changed existing behavior left the old test asserting the old behavior, so either implement rewrote it (the test and the code changed by the same hand) or tdd added a near-duplicate beside it. tdd now owns every test the requirements touch. Written by hand in a Claude Code session, not a devpipe run: no spec issue, no working spec folder, no archive entry.

## Decisions

DECIDED: tdd may rewrite an existing test when the requirements change what it asserts, and delete one only when the behavior it covers is removed — never loosen a test to make room.
DECIDED: a changed test carries the same expected-failure marker as a new one and must fail under it — one red check for both, no second mechanism.
DECIDED: plan.md lists each changed or deleted existing test with the acceptance criterion that justifies it — the human and review see why a test moved.
DECIDED: `existingTestFilesChangedByTdd` reads the files with removed lines between the pre-tdd commit and the unmark commit — code, not the stage's word, names what changed.
DECIDED: review's prompt names those files — a loosened or wrongly deleted test is the new risk, and the reviewer is the gate for it.
DECIDED: an RSpec example changed in place counts as tdd's when its first statement is an added marker line — the declaration line itself is unchanged, so added-line attribution alone missed it.
DECIDED: the write scope is unchanged — existing tests already sit on test-shaped paths.

## Chosen solution

A prompt change plus two code additions in `src/tdd.ts`: the RSpec attribution for an example changed in place, and the changed-files list handed to review. Rejected: a separate marker or a separate gate for changed tests — the existing marker and red check already prove a changed test fails before implement.

## Deferred and follow-ups

- A deletion has no red check — nothing is left to fail; plan.md's justification and review are its only gates.
- The changed-files list is file-level, not test-level — review reads the diff for which tests moved.
- The router rates the eval's task standard where trivial is correct — within the accepted one-rung overshoot, and a trivial run would skip tdd.

## Verification

- 2026-12-16, unit: `npm test` green, 415 pass, 0 fail, on the branch merged with master after the Forge and Tracker contracts landed. Covers a rewritten node:test test confirmed red, unmarked in place and named to the reviewer; added-only tests naming no changed file; an RSpec example changed under the marker; the prompt wording.
- 2026-12-17, eval, one run each: `tdd-changes-existing-test` passed ($0.33) — the divide-by-zero throw test no longer stands and three marked tests fail in its place; `tdd-writes-marked-failing-tests` still passes under the changed prompt ($0.29); `router-divide-by-zero` passed, standard picked where trivial was expected.
- 2026-12-17, eval on master before this change, with the task copied in (earlier prompt, result line not kept): `tdd-changes-existing-test` failed on the old-test check alone — four tests added beside the standing throw test ($0.28).
- Not verified live: no real run's tdd stage has changed an existing test; the RSpec path and the review sentence naming changed files have no eval.
