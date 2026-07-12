# Plan — model routing and escalation

Running decision log, implementation 2026-07-12.

- DECIDED: model selection moves wholly to src/router.ts (stage-by-tier table + escalation ladder); stages.ts no longer carries modelIdentifier — one source of truth for models
- DECIDED: standard tier reproduces the previously verified matrix; trivial drops implement/review to sonnet; deep raises plan to opus — savings only where the router actively chooses downward, upgrades where judgment is scarce
- DECIDED: complexity.md in the spec directory records the COMPLEXITY: line; runs that find the file skip the router — that file is the human override point and makes resume deterministic
- DECIDED: router is a tool-less Haiku query() capped at maxTurns 2 — maxTurns 1 is reported by the SDK as an error result even on a clean single reply, and an uncapped router once spent $0.18/97s trying to perform the task instead of rating it; the prompt now forbids performing the task
- DECIDED: only the implement model escalates, one ladder rung (haiku → sonnet → opus) per tripped gate, monotonic within a run, capped at opus
- DECIDED: route report (tier + escalations) prints from a finally block so halted runs report identically to completed ones
- DECIDED: --stages manual mode routes models by tier but never escalates — it has no feedback edges by design (specs/0001)
- Router smoke test 2026-07-12: "fix a typo" → standard (upward bias, defensible), power-function task → standard, ORM migration → deep; $0.004–0.013 per call after the maxTurns cap
