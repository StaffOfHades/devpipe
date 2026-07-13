# Interactive analyst stage

## Goal
Two interaction tiers. The plan/analyst stage becomes conversational — the human nudges, adjusts, or approves the proposed solution inside the stage session, IDE-style. Autonomous stages stay silent and halt only on tripped gates. Stopping is the default under uncertainty; interruption is not.

## Acceptance criteria
- [ ] The plan stage runs as a multi-turn session: it presents the proposed solution, surfaced concerns, and missing-knowledge questions in the terminal and accepts typed replies
- [ ] The session ends only on explicit human approval (or equivalent terminal signal), after which the stage writes final requirements.md
- [ ] Orchestration reads only the artifact; the conversation transcript is discarded
- [ ] --no-interactive preserves current headless behavior, relying on the OPEN: gate from 0001
- [ ] Interactivity is declared per stage definition; only the plan stage enables it initially

## Constraints
- DECIDED: conversation lives inside the stage boundary — the pipeline layer never routes on conversational content, only on artifacts (principle 4)
- DECIDED: transcript is ephemeral; anything decided in conversation must land in requirements.md as DECIDED: lines — specs are the memory
- DECIDED: interactivity is a per-stage property, not global — dense collaboration at judgment-heavy steps, silence elsewhere (interns model)

## Out of scope
- Interactivity for implement/review/merge-request
- Any UI beyond the terminal

## Open questions
- OPEN: exact SDK mechanism — streaming-input query() vs a permission/question callback; verify against current @anthropic-ai/claude-agent-sdk docs at implementation time
  DECIDED: streaming-input query() — an async-generator prompt yields human turns, and per-turn result messages gate the readline prompt (verified against SDK 0.3.207, 2026-07-13)
- Depends on 0001 (halt/resume must exist for the headless fallback).
