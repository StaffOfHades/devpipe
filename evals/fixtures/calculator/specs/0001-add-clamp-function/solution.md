# Solution — clamp function

Build verdict: build. No existing calculator function constrains a range; call
sites composing Math.min and Math.max by hand repeat the pattern this module
exists to name.

## quick-and-dirty

Single exported one-liner composing Math.max over Math.min in src/calculator.js,
tests for all three behavioral acceptance criteria. Satisfies every AC.

## robust

Converges with quick-and-dirty — a pure two-comparison function has no additional
correctness surface to buy.

## cheap-and-efficient

Converges with quick-and-dirty.

## status-quo

Leave call sites to compose Math.min/Math.max inline. Fails AC-1 through AC-4:
nothing exported, nothing tested.

DECIDED: solution quick-and-dirty — all build archetypes converge on the one-line
composition with tests covering AC-1 through AC-3
