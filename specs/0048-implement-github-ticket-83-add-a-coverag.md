---
type: feature-summary
title: Coverage report and floor for the unit suite
description: npm run test:coverage prints src/ coverage for the unit suite, fails below a floor, hints below a warning value; CI runs it beside npm test.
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
DECIDED: floors 80 / 80 / 80 and warning values 85 / 85 / 85 for lines, branches and functions — a baseline of acceptable coverage, not a target; each sits clear of run-to-run and platform wobble.
DECIDED: no ratchet — the owner's rule: a floor is a baseline, not a target to chase.
DECIDED: floors apply to suite totals, not per file — per-file floors would lock in today's known gaps.
DECIDED: the coverage command runs beside `npm test`, not instead — `npm test` keeps its wall time and cost, and CI and validate run both; a test failure still fails the coverage command.
DECIDED: the warning tier never changes the exit code — it is a hint read in the log or on the PR, not a gate.
DECIDED: floor and warning verdict lines print last on stderr — validate's failure report keeps only the last 50 lines, so the verdict must sit inside that tail, not only table rows.
DECIDED: source maps are written into `dist/` only, never `release/` — `tsconfig.json` is unchanged, and the release snapshot test asserts no map or coverage output.
DECIDED: the `tddReporter` reading (32% lines, 0% functions) is a measurement artifact — the reporter runs in a spawned runner that V8 coverage never records, a permanent undercount of about 20 lines and 1–2 functions; the floor is set from the totals as measured.
DECIDED: `.devpipe.json` is untouched — stages cannot write it; the owner adds the command to `validationCommands` by hand before merge.

## Chosen solution

The status-quo archetype. The wrapper spawns `tsc --sourceMap`, then `node --test` with `NODE_OPTIONS` appended by `--enable-source-maps`, the `dist/**` and `src/**` include pair, and the three threshold flags. Node's threshold flags own the floor (exit 1). The wrapper relays Node's threshold lines last on stderr, and after a passing run prints one line per metric below its warning value. Under GitHub Actions the same line is also emitted as a `::warning::` annotation. A signal-killed child or a failed build exits non-zero. The spec reporter is named explicitly so the table parse does not depend on TTY defaults.

Rejected: quick-and-dirty (one package script) cannot put the verdict inside validate's 50-line tail and has no warning tier. Robust (a custom totals reporter and data file) relies on an experimental event shape nothing measured and moves the gate off Node's own check. Cheap-and-efficient would drop `npm test` from CI, which the owner ruled out.

## Deferred and follow-ups

- Done by hand on the run branch (75ab2e4, 2026-12-21): `npm run test:coverage` follows `npm test` in `.devpipe.json` `validationCommands`.
- Follow-up, no issue filed, recorded in `docs/open-items.md`: hand a passing validate's coverage warning lines to review's prompt (needs a pipeline change, a prompt change and an eval).
- Out of scope: raising coverage (forge and CLI paths, test pruning); coverage of `evals/` runs and of target repositories.
- Review (APPROVE, four minor notes, open at merge): the script exits right after relaying output, which can truncate a large table for a slow pipe reader; when tests and a floor both fail, the closing lines name only the floor; the release walk's `coverage` segment match is broader than it needs to be; `AGENTS.md`'s `test/` line does not list the coverage script checks.

## Verification

Live, macOS, Node 24.19.0, 2026-12-21: the command exits 0 with `src/**/*.ts` rows only; totals 90.72 lines, 88.43 branches, 92.08 functions over 527 tests. A run with floors 80 / 95 / 99 exits 1 and names branches and functions below their floors last. A run with warnings 95 / 95 / 90 exits 0 and names lines and branches. The release snapshot test passes after a coverage run left map files in `dist/`.

Unit, free: argument assembly, the threshold-line relay, the totals-row parser, the warning function and the `NODE_OPTIONS` append, in `test/repository/coverageScript.test.mjs`; the release walk in `test/repository/releaseSnapshot.test.mjs`.

CI, ubuntu, 2026-12-21: `npm test` and the coverage command pass; totals 90.71 lines, 88.43 branches, 92.08 functions over 540 tests.

Unverified live, recorded in `docs/open-items.md`: the `::warning::` annotation on a PR, the flag-only source-map variant, the validate failure tail in a real devpipe run, and the build-failure, signal and spawn-error exit paths (no test exercises them).
