---
type: feature-summary
title: Deterministic eval routing and router evals
description: Stage evals pin their complexity tier and never call the router; router evals score the tier the router picks, so an eval failure points at one cause.
tags: [evals, routing, complexity-tier, harness, testing]
generated:
  by: devpipe/merge-request
  at: "2026-11-07T04:31:25.438Z"
sources:
  - "#24"
---

# Deterministic eval routing and router evals

## Goal

An eval failure must point at one cause. Stage evals now pin their complexity tier and never call the
router; router evals measure only the tier the router picks.

## Decisions

DECIDED: stage evals pin their tier in the task definition; the router does not run for them — one eval, one cause.
DECIDED: router choice is measured by router-only evals scored against an expected tier — costs cents, no stage runs.
DECIDED: halt-on-divergent-solutions pins standard, the tier whose sonnet plan stage failed on a real PR.
DECIDED: the pin binds the whole run, not only models — trivial skips the solution stage, so the pin also fixes which nodes run.
DECIDED: tiers are validated at task load, because the pipeline's tier parser silently falls back to standard on an unknown value.
DECIDED: pinning is eval-harness only — normal run, review, and tickets routing are unchanged.
DECIDED: a router eval passes at the expected tier or one rung above; two rungs above, any rung below, or an unparseable answer fails.
DECIDED: a router answer without exactly one valid COMPLEXITY line fails the eval, even when the standard fallback would match.
DECIDED: one router call per task per harness run; flakiness shows in the per-task track record, not in retries.
DECIDED: the previous-run comparison uses the latest result at the same tier; a newer different-tier result is printed, labeled with its tier.
DECIDED: a pin rewrites complexity.md and returns before any recorded file is read, so a stale file cannot defeat it.
DECIDED: prompts/plan.md states an OPEN line in requirements halts before research; a choice deferred to a later stage is a DECIDED line naming its owner.

## Chosen solution

Hybrid of the minimal and robust options. The pin is an optional argument to resolveComplexityTier, checked
before complexity.md and the router. The router call is split into askRouter, with classifyTaskComplexity
keeping its signature; resolveComplexityTier takes an injectable classifier, so a regression fails the free
suite instead of spending tokens. A strict answer parser sits beside the unchanged tier parser. Evals stay
in one file; the run log is untouched. Rejected: an environment-variable pin (every normal run would honor
it); splitting the harness into modules now (waits for named workflows); caching router answers (freezes
the track record).

## Deferred and follow-ups

- Running devpipe eval (owner's call; about $2 for stage tasks plus cents for router tasks).
- src/evals.ts is 522 lines; its module split waits for named workflows.
- runPipeline's pin forwarding has no unit test. A dropped argument would pass npm test and route silently
  while the result line still says pinned. Cross-check the recorded tier against the run log.
- Pin expectations for the other stage evals are revisitable; the owner accepted them for now.

## Verification

- Unit suite: 130 tests pass (npm test), re-run by the reviewer. Zero tokens.
- Not run: devpipe eval, router evals, pinned stage evals, the console report in a real terminal, and
  whether the plan rule stops the halt-on-divergent-solutions drift.
- Review verdict: APPROVE. Non-blocking nits: the forwarding gap above; lenient parsing of a COMPLEXITY
  line with trailing reason text (as the tier parser); the pin test depends on a non-repo temp directory.
