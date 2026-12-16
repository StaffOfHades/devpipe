# 0002 — Make the calculator's decimal results exact

Ticket: none. Task: fix 0.1 + 0.2 in the calculator.

## Goal

add(0.1, 0.2) returns 0.30000000000000004. Every calculator function must return exact decimal
results, while every existing caller keeps working unchanged.

## Acceptance criteria

1. add, subtract, multiply, divide and power compute in exact decimal arithmetic: add(0.1, 0.2)
   equals 0.3, multiply(1.1, 1.1) equals 1.21.
2. The public API is unchanged: same function names, same number arguments, number results.
3. divide keeps its divide-by-zero error; power keeps its integer-exponent rule and error text.
4. Results that cannot be exact (divide(1, 3)) round to 20 significant digits, half-even.
5. Every existing test in test/calculator.test.js passes unmodified; new tests cover 1–4 for
   each function.

## Constraints

- No runtime dependency: the package has none today, and the owner wants none added. A decimal
  representation (scaled BigInt) is written in the repository.
- Conversion between number and the decimal representation happens at the API boundary only.

## Decisions

DECIDED: scaled BigInt internally, converted at each function's entry and exit — no dependency.
DECIDED: half-even rounding at 20 significant digits — the common decimal default.

## Out of scope

- A new public decimal type; arbitrary-precision results exposed to callers.
