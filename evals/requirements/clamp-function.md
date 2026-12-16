# 0001 — Add a clamp function

Ticket: none. Task: add a clamp function to the calculator.

## Goal

Export clamp(value, lowerBound, upperBound) from src/calculator.js, constraining a number to an
inclusive range, in the style of the existing arithmetic functions.

## Acceptance criteria

1. A value inside the range is returned unchanged.
2. A value above upperBound returns upperBound; a value below lowerBound returns lowerBound.
3. A value equal to either bound returns that bound.
4. test/calculator.test.js covers 1–3 in the existing suite style.

## Constraints

- One function in src/calculator.js, tests in test/calculator.test.js; no other file changes.
- No input validation beyond what the existing functions do (add does none).

## Decisions

DECIDED: inclusive bounds on both ends — the common clamp contract.
DECIDED: lowerBound greater than upperBound is out of scope; no check is added.

## Out of scope

- Non-number inputs, argument-order checking, a separate module.
