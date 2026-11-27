---
type: feature-summary
title: Router rates the ticket text on --issue runs
description: The complexity router judges an --issue run from the full ticket text instead of its title, and records the context level and sufficiency it judged.
tags: [router, complexity, tickets, github, evals]
generated:
  by: devpipe/merge-request
  at: "2026-11-15T23:09:44.025Z"
sources:
  - "#25"
---

# Router rates the ticket, not its title

## Goal

On `--issue` runs the complexity router rates the ticket's content (title and body) instead of the pointer sentence. Fixes issue #25: a title that understates a cross-cutting change was tiered trivial, so the implement model was under-powered. Plan onward keep the pointer task description; task.md, the slug and run-log `taskDescription` are unchanged.

## Decisions

DECIDED: only the router call sees ticket text; plan onward keep the issue.md pointer — the router is tool-less, and the fix statement belongs to plan.
DECIDED: `--issue` runs rate at context level 2 (ticket text capped at 20000 chars); runs without `--issue`, review and tickets rate at level 1 with a byte-identical prompt — nothing changes outside the ticket path.
DECIDED: a forced re-rating (complexity.md deleted, run resumed) reads the spec folder's issue.md — one code path for fresh and resumed runs.
DECIDED: an empty or absent issue.md means level 1 — the change degrades to today's behaviour.
DECIDED: the router self-reports its context level (with a one-line why) and sufficiency (not-enough, enough, too-much); it is recorded, never gating — a missing or malformed report is recorded as unreported and never changes the tier.
DECIDED: no code threshold for "enough context" and no halt on a thin ticket — the router judges and the run continues.
DECIDED: the 20000-char cap applies to the issue.md text only; the pointer and extra instructions are bounded by the CLI argument, so level 1 inputs stay unchanged.
DECIDED: the R6 router eval passes at its expected tier or one above, through the existing scorer; the self-report check lives in the eval runner, so the scorer and its tests are untouched.

## Chosen solution

Solution "robust" over "status-quo". A new `src/routerInput.ts` owns everything the router sees (`RouterInput`, `routerInputForRun`, `routerInputForTicket`, `levelOneRouterInput`) and renders labelled Task and Ticket sections. Resolution returns a `RoutingDecision` recording its source (pinned, recorded or routed), the given level and the self-report. The run log gains one nullable nested `routing` object (additive, `schemaVersion` stays 1); complexity.md gets given, judged, sufficiency and why lines below the tier line; ticket evals take a nested `ticket` key with title and body. The pointer sentence moved to `issueTaskDescription` in `src/tracker.ts`, shared by the CLI and evals.

Why robust: recording the given level and routing source in code makes "did the judged level match what the router was given" answerable from the run log alone; status-quo would need parsing of pointer wording. Quick-and-dirty was rejected: it fails the run-log and self-report criteria. Cost is the largest diff of the candidates; no new dependencies.

## Deferred and follow-ups

- Context level 3 (all available material, e.g. written spec documents) and its cap: out of scope.
- Automatic re-rating and more than one rating per run: a follow-up that depends on this change.
- Fetching linked issues or comments: out of scope; only what the issue already holds is used.
- `devpipe review` routing still rates on its own text, not linked-issue text (`src/review.ts:240`).
- An explicit title-only rating for tickets is not built.

## Verification

- Unit, 2026-11-15: `npm test` green, 157 tests. `test/routerInput.test.mjs` covers the ticket text reaching the router verbatim, the 20000-char cap, forced re-rating, the pointer kept in task.md, tier parsing unchanged with and without the self-report, and the complexity.md and run-log content. `test/evals.test.mjs` covers ticket eval loading and rejection.
- Not run live: the new router eval (`devpipe eval` costs money; owner's call), so the self-report and level 2 routing have not run against the model.
- Not covered by a unit test: the one pipeline line that passes the ticket input into routing (no run without a worktree); the eval's parseable-report check, whose predicate is tested but not the runner.
- Review (none blocking): the self-report parser ignores numbered lines and keeps a trailing period in the why. Cosmetic; no gate depends on it.
