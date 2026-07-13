# 0009 — Eval harness

## Goal

A fixed set of pipeline tasks re-runnable on any prompt/model/routing change,
scored mechanically and logged per devpipe version — the measurement that tells us
whether a change reduced cost or nudging without breaking outcomes (interns model:
improvements land in durable assets; the harness proves they were improvements).

## Acceptance criteria

- AC-1: `devpipe eval [--only <name>]` runs every task JSON in `evals/tasks/`
  (or just one), headless, sequentially.
- AC-2: each eval runs against a disposable copy of a fixture repo from
  `evals/fixtures/<name>/` (copied to a temp dir, git-initialized, committed) —
  runs cannot contaminate fixtures or each other; the copy's path is printed and
  kept for post-mortem.
- AC-3: an eval passes when the run outcome matches `expectedOutcomePrefix`, the
  review verdict matches `expectedVerdict` (when specified), and every
  `checkCommands` entry exits 0 in the run's repo copy.
- AC-4: each eval appends one line to `evals/results.jsonl`: harness run id,
  devpipe commit (with dirty marker), eval name, pass/fail with per-criterion
  detail, and the full run-log entry (stages, models, costs, tier, escalations).
- AC-5: after a harness run, the console compares against the previous harness run
  in results.jsonl: pass/fail transitions and total-cost delta per eval.
- AC-6: a pipeline error in one eval records a failed result and does not stop the
  remaining evals.
- AC-7: three seed evals exist: a standard-tier feature (power function), a
  trivial-tier feature (isEven), and a gate eval expecting an OPEN halt.

## Constraints

- Eval definitions are JSON (machine-read config, like .devpipe.json); fixtures are
  plain file trees, git-initialized at eval time — no nested .git in the devpipe repo.
- Evals run with worktrees disabled — the temp copy is already the isolation.
- Results capture reuses the run-log pipeline via a per-harness DEVPIPE_RUN_LOG
  override; no second metrics path.
- results.jsonl is committed — eval history is project memory like specs are.
- No new dependencies; no parallelism in v1 (the pipeline-start tag is repo-global,
  and sequential cost attribution is easier to read).

## Out of scope

- LLM-judged quality scoring — v1 scores only what code can check; verdict quality
  itself is what the review stage is for.
- Statistical aggregation over repeated runs of the same eval (model variance) —
  revisit once results.jsonl has enough history to say whether it matters.
- CI integration; the harness is run by the owner, deliberately (it spends real money).
- Auto-pruning temp copies.

## Open questions

OPEN: Should eval tasks live as ~10 synthetic tasks now, or accrue from real work?
DECIDED: seed 3 synthetic now, accrue the rest — the roadmap's "~10 real tasks"
only become real by harvesting actual devpipe runs that needed nudging; each
correction that lands in a prompt should gain a regression eval here.
