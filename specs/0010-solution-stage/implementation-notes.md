# Implementation notes — solution stage

Running decision log, implementation 2026-07-15. First spec to use the
implementation-notes.md name (AC-13); prior specs' plan.md logs stay as-is.

- DECIDED: archetype definitions live entirely in prompts/solution.md — code knows only the artifact name, the OPEN gate, and the DECIDED: solution check; taxonomy changes are prompt edits (interns model)
- DECIDED: solution stage buildPrompt includes the task description (like plan, unlike research) — gate-behavior instructions in the task must reach the stage without relying on plan transcribing them into requirements.md; the divergence eval depends on this
- DECIDED: missing DECIDED: solution line halts with resume node solution (mirrors the review no-VERDICT halt); divergence OPEN halts with resume node implement — the human edits solution.md, the answer is already there
- DECIDED: trivial-tier stub writes only when solution.md is absent — a resumed run with a hand-edited solution.md must not be clobbered
- DECIDED: solution row routes sonnet/sonnet/opus; the trivial cell stays populated so an explicit --stages solution on a trivial-rated task still runs the stage (skip applies only to the automatic path)
- DECIDED: fixture calculator's spec-authoring skill copy was missing the numbered-marker rule from the OPEN-1: fix (root skill only) — synced; fixture skills must be treated as copies to sync on every skill edit
- Verified 2026-07-15 ($2.89 harness total, all four evals PASS): headless solution DECIDEs and proceeds on standard tier (add-average $1.19, +$0.24 vs prior baseline, the solution stage itself $0.12/6 turns); trivial-tier stub skip fires and implement consumes the stub (isEven $0.81, marginally cheaper than before); the divergence gate halts with outcome "halt: open questions in solution.md" and a --from implement resume hint; the plan OPEN gate is unaffected ($0.07)
- Note: the divergence eval routed deep, not standard — the router read the multi-archetype instruction itself as complexity; acceptable (upward bias by design), recorded for tier-calibration history
- Not yet exercised: an interactive solution session in a real terminal (same last mile as specs/0003), and a run where archetypes converge to a hybrid DECIDED
