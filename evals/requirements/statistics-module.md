# 0003 — Add a statistics module

Ticket: none. Task: add mean, median and mode to the calculator package.

## Goal

A new src/statistics.js exports mean(values), median(values) and mode(values) over an array of
numbers, reusing the calculator's add and divide, and package.json exposes it beside the
calculator.

## Acceptance criteria

1. mean returns the arithmetic mean; median the middle value, or the mean of the two middle
   values for an even count; mode every most frequent value, ascending.
2. Each function throws an Error naming the function when values is empty or holds a non-number.
3. mean and median compute through add and divide from src/calculator.js.
4. package.json gains an exports map with "." for src/calculator.js and "./statistics" for
   src/statistics.js; existing imports keep working.
5. test/statistics.test.js covers 1–4, including the export path.

## Constraints

- No new dependency; the input array is never mutated (median sorts a copy).

## Decisions

DECIDED: mode returns an array even for a single mode — one return shape for callers.
DECIDED: a separate module, not new functions in src/calculator.js — statistics take arrays, the
calculator takes operands.

## Out of scope

- Variance, standard deviation, weighted means.
