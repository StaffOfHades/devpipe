# Model routing and escalation

## Goal
Choose per-stage models per run by task complexity instead of a fixed matrix, with deterministic escalation on failed gates. Prediction sets the starting model; escalation is the safety net.

## Acceptance criteria
- [ ] Before the plan stage, one Haiku call reads the task description and emits a single line COMPLEXITY: trivial | standard | deep; code validates against that whitelist, defaulting to standard on invalid output
- [ ] The COMPLEXITY line is recorded in the spec directory and human-overridable by editing before resume
- [ ] A fixed (stage, tier) → model table in code maps tiers to model ids; no agent ever picks a model
- [ ] Retry edges (validation failure, REQUEST_CHANGES) escalate the implement model one level before re-entering
- [ ] Router prompt biases upward: when uncertain, pick the higher tier
- [ ] Per-run report prints the chosen tier and any escalations that occurred

## Constraints
- DECIDED: underestimation costs more than overpayment — a weak model takes a wrong turn and keeps going; bias every ambiguity toward the stronger model
- DECIDED: the router emits one machine-readable line; the mapping lives in code (principle 4)
- DECIDED: escalation is per-edge and monotonic within a run — never de-escalate mid-pipeline

## Out of scope
- Pipeline-shape selection by classifier (shape presets remain human-chosen)
- Per-turn or mid-stage model switching

## Open questions
- OPEN: tier calibration — revisit the (stage, tier) table once run-log JSONL (roadmap) accumulates enough runs to compare tiers against verdicts
- DECIDED: the table is a living document, tested and refined over time against the run log — first experiment is Haiku on trivial-tier implement, judged by escalation rate (breaks even if ≥~25% of trivial runs complete without escalating). Haiku is a candidate only for gate-guarded stages; plan and review stay sonnet-or-better — plan must know what it doesn't know, review is the gate with no gate behind it
- Depends on 0001 (transition table provides the retry edges).
