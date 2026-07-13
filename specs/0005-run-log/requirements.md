# 0005 — Per-run cost/turns log (JSONL)

## Goal

Every pipeline run appends one JSON line to a persistent run log, capturing per-stage
model, cost, turns, and duration plus run-level routing and outcome — the data source
for tier calibration, the Haiku trivial-implement experiment (0002), and the eval
harness (roadmap 9).

## Acceptance criteria

- AC-1: every `runPipeline` invocation appends exactly one line, on every exit path:
  completion, gate halt, manual `--stages` sequence, and thrown error.
- AC-2: each line records: schema version, run id, start/finish timestamps, repository
  path, spec directory name, task description, complexity tier, resume node, manual
  stage list, outcome string, escalation events, total cost, and a per-stage array of
  {stageName, modelIdentifier, interactive, costUsd, durationMs, numTurns}.
- AC-3: the router's classification call appears as a `route` pseudo-stage entry.
- AC-4: a failure to write the log prints a warning and never fails the run.
- AC-5: the file is line-delimited JSON queryable with jq, no trailing commas or wrapping.

## Constraints

- No new dependencies; `node:fs` appendFileSync and `node:crypto` randomUUID only.
- Stage `resultText` is excluded from the log — it is transcript noise, not metrics.
- Log schema changes bump `schemaVersion`; old lines are never rewritten.

## Out of scope

- Query/report tooling (`devpipe log` subcommand) — jq is the query interface for now.
- Token counts (SDK result exposes cost, not per-stage token totals) — revisit if the
  SDK surfaces usage fields worth splitting out.
- Log rotation or size caps.

## Open questions

OPEN: Where should the log live — global per machine, or per target repo?
DECIDED: global `~/.devpipe/runs.jsonl`, overridable via `DEVPIPE_RUN_LOG` — the log
measures devpipe (router accuracy, escalation rate, model experiments) across all
repos; each entry carries `repositoryPath`, so per-repo slicing is a jq filter.

OPEN: One line per run or one line per stage event?
DECIDED: one line per run with a nested `stages` array — run-level context (tier,
escalations, outcome) stays attached to the stages it explains; jq flattens trivially
(`.stages[]`) when per-stage analysis is wanted.
