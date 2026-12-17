---
type: feature-summary
title: Forge and Tracker contracts with a recorded project forge
description: Every code-host and ticket call goes through one Forge or Tracker contract with a class per host, and the project's forge is detected at command start and recorded in git config.
tags: [forge, tracker, contracts, forge-detection, refactor]
generated:
  by: claude-code
  at: "2026-12-17T05:13:17.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/pull/66"
---

# Forge and Tracker contracts with a recorded project forge

Builds on [Forge-agnostic issue intake and merge requests](./0008-forge-agnostic-integration.md), [Tracker write paths](./0013-tracker-write-paths.md) and [Ticket context fetch for --issue runs](./0030-implement-github-ticket-27-fetch-ticket-.md).

## Goal

Forge calls were spread over publish, review, cleanup and tracker, each branching on the forge name and detecting it again from the remote. Callers now know inputs and outputs only: one `Forge` contract (issues, merge requests, reviews) and one `Tracker` contract (fetch with context, create, comment, transition, link), one class per host. Written by hand in a Claude Code session, not a devpipe run: no spec issue, no working spec folder, no archive entry.

## Decisions

DECIDED: `src/forge.ts` owns the `Forge` contract and `src/forges/` one class per forge (gh, glab, Bitbucket REST) — a method throws when the forge refuses; falling back is the caller's decision.
DECIDED: `src/tracker.ts` owns the `Tracker` contract and `src/trackers/` one class per tracker — GitHub and GitLab extend the plain forge-issue tracker Bitbucket uses; Jira REST stands alone.
DECIDED: the ticket-read logic moved to `src/trackers/ticketContext.ts` unchanged — shared retried reads and the one assembly that applies the caps.
DECIDED: the free tracker functions are gone; callers use `projectTracker(dir)` — one way to reach a tracker.
DECIDED: the project's forge is recorded as `devpipe.forge` in the repository's git config — every worktree reads the same value, no stage can write `.git`, and `git config devpipe.forge` shows it.
DECIDED: detection order is the `.devpipe.json` `forge` key, then the origin host; the key outranks the record on every read — it is the owner's explicit word.
DECIDED: the forge is detected again at the start of every run and of `cleanup`, `review`, `tickets` and `ticket-note`, nowhere mid-command — subcommands that only read the record acted on a host the repository had left (code review, 2026-12-16).
DECIDED: an origin whose host names no forge keeps the record and prints one line naming the `forge` key — clearing it would discard a record hand-set for a self-hosted host, and silence hid a stale one.
DECIDED: publish, review, tickets, the ticket note, cleanup's status read and the pipeline accept the forge or tracker they work through, defaulting to the project's own — the unit suite hands them in-memory implementations and asserts on what they were asked to do.
DECIDED: the forge classes and `JiraTracker` take no command-runner argument and have no unit tests of their own — thin CLI and REST mappings a live run proves; the seam existed only for spy tests.
DECIDED: review bodies reach `gh pr comment` and `gh pr review` through `--body-file -`, Bitbucket bodies through `--data-binary @-` — bodies travel on stdin, never as arguments.
DECIDED: `tsconfig.json` gains `noImplicitOverride` and `noImplicitReturns`; `skipLibCheck` stays — without it the build fails inside the Agent SDK's type definitions.

## Chosen solution

Two interfaces with a class per host, chosen once per repository by `findProjectForge` / `projectTracker` and passed into the code that uses them. Rejected along the way: fake gh / glab / curl binaries on PATH (slow, and they tested the fakes), then spies on a command runner injected into each class (a production seam kept only for tests).

## Deferred and follow-ups

- Known cost: a repository relying on a hand-set record for an unrecognised host prints the warning on every command until the `forge` key is set.
- Unit tests for the real forge classes and `JiraTracker` writes — waiting on a live run to say whether they are worth having.
- Live verification of every path stays open in docs/open-items.md (Forges and trackers).

## Verification

- 2026-12-16, unit: `npm test` green, 411 pass, 0 fail. Covers forge detection, the record, re-detection after a host move, the kept record on an unrecognised origin, a worktree reading its repository's record, and every contract user against the in-memory `Forge` and `Tracker`.
- Not verified live: no publish, review post, cleanup status read, ticket fetch or ticket write has gone through the contracts against a real forge or Jira; no real run has written the `devpipe.forge` record; the changed stdin call shapes have never reached gh or Bitbucket.
