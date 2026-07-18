# Requirements — clamp function

Goal: export a clamp(value, lowerBound, upperBound) function from src/calculator.js
that constrains a number to an inclusive range, following the conventions of the
existing arithmetic functions.

Acceptance criteria:

- AC-1: a value already inside the range is returned unchanged
- AC-2: a value above upperBound returns upperBound
- AC-3: a value below lowerBound returns lowerBound
- AC-4: tests in test/calculator.test.js cover AC-1 through AC-3 in the existing suite style

Constraints:

- No input validation beyond what existing functions do (add at src/calculator.js:1 does none)

Out of scope: argument order checking (lowerBound greater than upperBound), non-number inputs.

DECIDED: inclusive bounds on both ends — matches the common clamp contract
