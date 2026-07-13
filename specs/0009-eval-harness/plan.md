# Plan — eval harness

Running decision log, implementation 2026-07-13.

- DECIDED: eval = JSON definition in evals/tasks/<name>.json + fixture file tree in evals/fixtures/<name>/ — definitions are machine-read config like .devpipe.json, fixtures carry no .git (initialized per run), the file basename is the eval name
- DECIDED: each eval runs in a mkdtemp copy of its fixture with worktrees disabled — the copy is the isolation; worktree mode would leave ~/.devpipe/worktrees accumulation for throwaway repos
- DECIDED: the fixture copy gets local git identity (devpipe-eval / eval@devpipe.local) at init — this machine has no global gitconfig and checkpoint commits inside the run need one; evals must not depend on host git state
- DECIDED: outcome capture reuses the run log via a per-eval DEVPIPE_RUN_LOG pointed inside the copy — one metrics path, and the eval result embeds the full RunLogEntry so results.jsonl loses nothing the run log knows
- DECIDED: pass = outcome prefix match AND verdict match when specified AND all checkCommands exit 0 AND no pipeline error; a pipeline error records a failed result and the harness continues (AC-6)
- DECIDED: results.jsonl lines carry devpipe commit hash with a -dirty marker — an eval result that can't be tied to a code+prompt state is noise; results.jsonl is committed like specs are
- DECIDED: comparison baseline is the latest prior result per eval name in results.jsonl, printed as pass/fail transitions ([REGRESSION]/[recovered]) and per-eval cost delta — no separate baseline file to curate
- DECIDED: failed evals keep their repo copy and print its path; passed copies are also kept (os tmpdir cleans itself) — post-mortem access beats tidiness in v1
- DECIDED: `devpipe eval` exits 1 on any failure — scriptable, but CI integration is deliberately out of scope; the harness spends real money and the owner pulls the trigger
- DECIDED: seed evals are two completion paths at different tiers (average: standard; isEven: trivial, the specs/0002 Haiku-experiment probe) plus the OPEN-halt gate regression guarding the OPEN-1: bypass class
- Verified 2026-07-13 ($2.01 total): smoke run of the gate eval passed and appended to results.jsonl; full three-eval baseline run passed (average $0.94 standard-tier, isEven $0.84 trivial-tier, halt $0.11) with the cost-delta comparison firing on the repeated gate eval; router tiers matched expectations; exit codes 0
- Baseline note for the specs/0002 Haiku experiment: trivial-tier isEven costs $0.84 end-to-end with sonnet implement/review — barely under standard-tier average ($0.94 with opus), so the trivial tier's discount is currently small and the Haiku experiment has room to matter
