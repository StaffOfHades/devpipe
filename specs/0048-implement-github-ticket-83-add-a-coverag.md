---
type: feature-summary
title: Coverage report and floor for the unit suite
description: npm run test:coverage prints src/ coverage for the unit suite, fails below a floor, hints below a warning value; CI runs it beside npm test, validate runs it alone and reports pass, warning or fail.
tags: [testing, coverage, ci, node-test, validation]
generated:
  by: devpipe/merge-request
  at: "2026-12-22T04:45:50.919Z"
sources:
  - "#83"
---

# Coverage report and floor for the unit suite

## Goal

A coverage drop in devpipe's own code fails a command instead of surfacing in a manual audit, and a reader sees per-file line, branch and function coverage against `src/` in one command. Tracked as GitHub #83.

## Decisions

DECIDED: Node built-in coverage (`--experimental-test-coverage`), no jest or c8 — every mechanism needed was verified with it, and the minimal-dependencies constraint leaves no reason to add a package.
DECIDED: `scripts/coverage.mjs` wraps the run, following the release script's pattern — it builds with `tsc --sourceMap`, passes the include pair and three thresholds from one constant object, and relays output.
DECIDED: floors 80 / 80 / 80 and warning values 85 / 85 / 85 for lines, branches and functions — working numbers for now, named by the owner and derived from nothing (owner, 2026-12-21); each sits clear of run-to-run and platform wobble, about 10 points under the measured totals.
DECIDED: no ratchet — the levels are raised by hand.
DECIDED: floors apply to suite totals, not per file — per-file floors would lock in today's known gaps.
DECIDED: in CI the coverage command runs beside `npm test`, not instead — `npm test` keeps its wall time and cost; a test failure still fails the coverage command.
DECIDED: devpipe's own validate runs the coverage command alone (owner, 2026-12-21) — the suite runs once, and Node prints the failing tests after the coverage table, inside validate's 50-line tail.
DECIDED: validate reports each command as pass, warning or fail (owner, 2026-12-21) — a passing command's lines that open `<tool> warning: `, on either stream, are printed as the warning outcome and returned as `warningLines`; never a failure.
DECIDED: the warning tier never changes the exit code — it is a hint read in the log, on the PR or in validate's output, not a gate.
DECIDED: floor and warning verdict lines print last on stderr — validate's failure report keeps only the last 50 lines, so the verdict must sit inside that tail, not only table rows.
DECIDED: source maps are written into `dist/` only, never `release/` — `tsconfig.json` is unchanged, and the release snapshot test asserts no map or coverage output.
DECIDED: the `tddReporter` reading (32% lines, 0% functions) is a measurement artifact — the reporter runs in a spawned runner that V8 coverage never records, a permanent undercount of about 20 lines and 1–2 functions; the floor is set from the totals as measured.
DECIDED: `.devpipe.json` is changed by hand on the run branch — stages cannot write it.

## Chosen solution

The status-quo archetype. The wrapper spawns `tsc --sourceMap`, then `node --test` with `NODE_OPTIONS` appended by `--enable-source-maps`, the `dist/**` and `src/**` include pair, and the three threshold flags. Node's threshold flags own the floor (exit 1). The wrapper relays Node's threshold lines last on stderr, and after a passing run prints one line per metric below its warning value. Under GitHub Actions the same line is also emitted as a `::warning::` annotation. A signal-killed child or a failed build exits non-zero. Every path sets `process.exitCode` and returns, since `process.exit` after a write drops lines a slow pipe reader has not taken. The spec reporter is named explicitly so the table parse does not depend on TTY defaults.

Rejected: quick-and-dirty (one package script) cannot put the verdict inside validate's 50-line tail and has no warning tier. Robust (a custom totals reporter and data file) relies on an experimental event shape nothing measured and moves the gate off Node's own check. Cheap-and-efficient would drop `npm test` from CI, which the owner ruled out.

## Deferred and follow-ups

- Done by hand on the run branch (2026-12-21), after `devpipe review 87` (REQUEST_CHANGES): `npm run test:coverage` is the one entry in `.devpipe.json` `validationCommands`; validate's warning outcome (`src/pipeline/validation.ts`, now `spawnSync` so a passing command's stderr is read); the exit-code fix; the release walk narrowed to map files and a folder named `coverage`; `AGENTS.md` and README corrected.
- From a second review of the branch (2026-12-22), fixed by hand: the script strips colour codes before reading the table and the threshold lines (`FORCE_COLOR` hid the warning tier) and words a skipped warning check as a warning line; only Node's own threshold diagnostic names a floor, and failing tests beside a missed floor get their own closing line; validate's stall comparison masks coverage table cells and decimal percentages, which differ by hundredths between runs of an unchanged tree; forge, tracker and publish commands run with `NO_COLOR` and without `CLICOLOR_FORCE`, `GH_FORCE_TTY` and `FORCE_COLOR`, since `gh` colours piped JSON under the first two; the script names no reporter when the inherited `NODE_OPTIONS` already does, since the tdd red check's spec reporter beside the script's own printed every line twice.
- Follow-up, no issue filed, recorded in `docs/open-items.md`: hand validate's warning lines to review's prompt (needs a prompt change and an eval).
- Out of scope: raising coverage (forge and CLI paths, test pruning); coverage of `evals/` runs and of target repositories.
- In-run review (APPROVE, four minor notes): three are fixed by the hand changes above; open at merge: when tests and a floor both fail, the closing lines name only the floor (the failing tests sit just above them, inside validate's tail).

## Verification

Live, macOS, Node 24.19.0, 2026-12-21: the command exits 0 with `src/**/*.ts` rows only; totals 90.72 lines, 88.43 branches, 92.08 functions over 527 tests. A run with floors 80 / 95 / 99 exits 1 and names branches and functions below their floors last. A run with warnings 95 / 95 / 90 exits 0 and names lines and branches. The release snapshot test passes after a coverage run left map files in `dist/`.

Live, macOS, Node 26.12.0, 2026-12-21, the hand changes: devpipe's validate node run over the worktree passes on the coverage command alone in 98 s (547 tests); with warnings raised to 95 / 95 / 90 it prints the warning outcome with the line and branch lines and still passes. A failing test under coverage prints after the table (checked on a two-test file).

Live, macOS, Node 26.12.0, 2026-12-22: validate with `FORCE_COLOR=1 CLICOLOR_FORCE=1` and warnings raised to 95 / 95 / 90 prints the warning outcome and passes (552 tests); `gh pr view --json` through the forge runner parses with `CLICOLOR_FORCE` and `GH_FORCE_TTY` set. `glab` under those variables was not run. The coverage command run with the tdd red check's `NODE_OPTIONS` (its reporter plus spec on stdout) exits 0 with one summary and one table over 553 tests, and the tdd reporter writes its results; a full red check inside a run was not made.

Unit, free: argument assembly, the threshold-line relay, the totals-row parser, the warning function and the `NODE_OPTIONS` append, in `test/repository/coverageScript.test.mjs`; the release walk in `test/repository/releaseSnapshot.test.mjs`.

CI, ubuntu, 2026-12-21: `npm test` and the coverage command pass; totals 90.71 lines, 88.43 branches, 92.08 functions over 540 tests.

Unverified live, recorded in `docs/open-items.md`: the `::warning::` annotation on a PR, the flag-only source-map variant, the validate failure tail and warning outcome in a real devpipe run, the tdd red check through the coverage command, and the build-failure, signal and spawn-error exit paths (no test exercises them).
