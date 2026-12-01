---
type: feature-summary
title: Run-start failure logging and spec-less worktree cleanup
description: A run that fails or is interrupted after its spec number is assigned now writes one run-log line, and cleanup names spec-less worktrees instead of calling them unpublished.
tags: [run-log, cleanup, signals, worktree, pipeline]
generated:
  by: devpipe/merge-request
  at: "2026-11-30T02:14:10.424Z"
sources:
  - "#50"
---

# 0027 — Run-start failures and interrupts reach the run log

## Goal

Source: GitHub #50. A run that failed or was interrupted before its main `try` left a worktree and branch with no spec folder and no run-log line. The next run took the following number, and cleanup reported the orphan as "never published" (incident 2026-11-28, worktree 0023).

Every run holding a spec number now appends exactly one run-log line:
- start-up failures get `error: <first line of message>`, e.g. `error: worktree setup failed: npm ci`;
- SIGINT or SIGTERM at any point gets `error: interrupted by <SIGNAL> during <step>` and exits 128 + signal;
- the pre-stage line carries NNNN-slug, repository path, requested task, a `startedAt` from before number assignment, and no stages.

`devpipe cleanup` reports a worktree with neither spec folder nor archive folder as `kept: no spec folder (run never started)`. `--force` by name removes it; its number stays burned.

## Decisions

DECIDED: cleanup never removes a spec-less worktree on its own — it may hold uncommitted work, so `--force` by name stays the only removal path.
DECIDED: spec numbers are never reused — a forced spec-less removal archives a cleanup.md, so the number stays counted.
DECIDED: the guarantee starts at number assignment, not worktree creation — numbers are reserved then, so every numbered run logs a line.
DECIDED: start-up outcomes use only the error's first line — setup output can run to 30 lines; console failure output is unchanged.
DECIDED: interrupt outcomes keep the `error:` prefix — the eval harness matches that family.
DECIDED: one line per run — the finally writes it through a once-flag the signal path shares, and writes before removing listeners.
DECIDED: a pending signal is read after two event-loop turns at the top of the finally — a signal raised during sync work that then returns (publish, a halt) must not be lost with the listeners.
DECIDED: a setup, validation or publish child killed by SIGINT or SIGTERM counts as an interrupt even when devpipe got no signal — a sync call cannot see a pending signal; ETIMEDOUT stays a named validation failure.
DECIDED: startedAt is taken before number assignment for every run — the pre-stage line requires it, so durations now include worktree setup.
DECIDED: run-log schemaVersion stays 1 — no field was added or changed.

## Chosen solution

Shared start-up context (`startRun`), one run-log builder used by the pre-stage window and the main `try`, and signal handling in its own module (`src/runInterruption.ts`). A typed `RunInterruptedError` is thrown from the setup, validation and tdd red-check child sites when the child died by signal; publish and ticket-note fallbacks rethrow it so no outward write follows an interrupt. Readline Ctrl+C is forwarded to the process. Cleanup's keep reason takes spec and archive folder presence. Chosen over inline listeners in `runPipeline`, which would need the next reader to rediscover which call sites are covered. Git helper calls are not wrapped: each takes milliseconds and its signal lands at the next await.

## Deferred

- Auto-removing orphaned worktrees; retrying failed setup commands; resuming an orphan with `--spec`.
- SIGKILL and power loss stay unlogged; an interrupted stage's partial cost and turns are not recorded.
- Known limit: a SIGTERM sent to devpipe's pid alone (no process group) during sync work is recorded against the step where it lands, and publish may open the MR first. Ctrl+C reaches the group and is attributed correctly.
- Unverified: Ctrl+C at a `devpipe tickets` prompt now ends the process by signal, since that command installs no listener.

## Verification

- Unit (2026-11-29): `npm test` 262 pass, 0 fail. Covers the setup-failure line, the cleanup reasons, forced spec-less removal with the number burned, the tdd red-check restore on throw, and publish/ticket-note interrupt rethrows.
- Spawned CLI in its own process group: a stage binary that cannot start, and fake git/gh that kill themselves with SIGINT. Asserts exit code, one line, exact outcome, and no outward calls.
- Not run live: SIGINT/SIGTERM during a real stage session or at an interactive prompt; forced removal of a real spec-less run.
