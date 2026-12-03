---
type: feature-summary
title: Observations log for devpipe friction and emergent behavior
description: Stages write friction in devpipe itself to observations.md, code files each new line into a global JSONL log, and devpipe observe adds, lists and files entries by hand.
tags: [observations, harvest, observe-cli, write-scope, jsonl]
generated:
  by: devpipe/merge-request
  at: "2026-12-03T05:55:01.358Z"
sources:
  - "#53"
---

# Observations log for devpipe friction and emergent behavior

## Goal

Friction in devpipe itself (a confusing gate, a missing tool, prompt ambiguity, emergent behavior) had no durable home. It landed in an artifact's Follow-ups section and was archived unseen (the 2026-11-28 solution-stage case). Stages now write it to `observations.md`, code files each new line in `~/.devpipe/observations.jsonl`, and the human lists and files it. GitHub #53. Sits beside [the run log](./0005-run-log.md).

## Decisions

DECIDED: observations are a file, not a marker line, so the spec parser and specFormatVersion stay unchanged.
DECIDED: observations are about devpipe itself; follow-ups on the target repository's code stay in the artifacts.
DECIDED: every agent stage, standalone review and tickets get one shared line naming a bundled skill, because an unnamed skill was ignored ([spec format drift](./0020-stop-spec-format-drift-every-spec-writin.md)).
DECIDED: tdd and implement may write observations.md in their working folder by exact path; no other path becomes writable.
DECIDED: entries are stored verbatim; the skill's one-line template is guidance and no code parses its fields.
DECIDED: harvest runs after a stage's normal end, halt or thrown error, never on SIGINT or SIGTERM; the next harvest picks up an interrupted stage's lines.
DECIDED: attribution follows the writer, read from checkpoint commits, so a human-added line is stage human, never the harvesting stage.
DECIDED: observe --spec writes the spec folder only for a live run; an archived run gets the global log entry only; a name matching nothing exits 1 with nothing written.
DECIDED: filing stays a human step; devpipe never creates issues from observations.
DECIDED: the global log is append-only with one reader; a failed harvest warns and never fails a run, while a failed observe write exits 1.
DECIDED: observations.md is subject to the print-only format lint and the 120-line cap, not exempt as an append-only log.
DECIDED: observations stay in the working folder; the merge-request summary gets no Observed section.
DECIDED: observe refuses spec names with path separators or a leading dot, and text with line breaks, so one entry is one line under one folder.

## Chosen solution

Robust archetype, the only one meeting every attribution and dedupe decision. An entry id is the first 10 hex of sha256 over the JSON of [repository, spec, text, ordinal]. Dedupe reads the ids already in the log, so resume needs no state file. Harvest wraps the agent node in try/finally and blames each new line to its writer. The checkpoint commit subject builder and parser sit together in src/hooks.ts so blame cannot drift from the commit format. Rejected: a before/after diff of the file (loses interrupted-stage lines and cannot tell identical lines apart) and snapshot-diff attribution (cannot attribute interrupted lines to their writer). Cost: one git blame per harvest.

## Deferred and follow-ups

- Review finding awaiting the owner's fix-or-accept call: observe --spec run from inside a run's checkout can record the same note twice, once under the checkout path and once under the worktree path. No test covers it.
- Tickets harvests every line of an existing observations.md in its document folder as the tickets stage's; this assumes the folder holds no unrelated file.
- A line a human adds after the last stage is never harvested; devpipe observe is the path for it.
- A human line typed during an interactive session and swept into an agent's checkpoint commit is attributed to that stage (joint-work limit).
- Follow-up spec: cleanup gathers archived observations into a dedicated folder, alongside the global log. Backfill of past runs is out of scope.
- Out of scope: feeding observations into tickets or evals automatically, and deduplicating similar entries across runs.

## Verification

- 2026-12-02, unit suite: npm test, 303 tests, all pass. Covers new-line-only harvest, resume dedupe, the env override, observe, --list, --filed, a missing or empty file as a no-op, each write scope's observations path, and a prompt test that every builder carries the shared line for its own folder.
- Not run live: harvest and observe are verified by unit tests only.
- The regression eval solution-records-devpipe-friction (Sonnet solution stage) is committed but not run, since a paid run is the owner's call. It fails on the pre-change prompts by construction, because no stage wrote observations.md; that is argued in review, not shown by a run.
