# Plan — per-run cost/turns log

Running decision log, implementation 2026-07-13.

- DECIDED: new src/runLog.ts owns path resolution and the append; pipeline.ts only assembles the entry — keeps the logging surface swappable if JSONL ever becomes a database
- DECIDED: global `~/.devpipe/runs.jsonl`, `DEVPIPE_RUN_LOG` env override — the log measures devpipe across repos; entries carry repositoryPath for per-repo jq slicing
- DECIDED: one line per run, nested stages array — run-level context (tier, escalations, outcome) stays attached; `jq '.stages[]'` flattens when needed
- DECIDED: append happens in runPipeline's finally block with a catch that records `error: <message>` and rethrows — one write site covers completion, all four halt sites, manual mode, and thrown errors
- DECIDED: haltPipeline returns `halt: <reason>` so every halt site sets the outcome in one expression; runManualStageSequence returns its outcome string and pushes into the shared stageResults array
- DECIDED: StageRunResult gains modelIdentifier and interactive, set where the run happens (runStage false, runInteractiveStage true) — the log needs per-stage model attribution for the escalation and Haiku experiments
- DECIDED: resultText excluded from log entries — transcript noise, not metrics; the destructure in the finally block drops it explicitly
- DECIDED: appendRunLogEntry swallows its own failures with a console warning — a broken log must never fail a paid run
- DECIDED: router model id extracted to exported routerModelIdentifier const so the route pseudo-stage entry attributes correctly
- DECIDED: complexity classification moved inside the try — a router failure now also produces a log entry (`error:` outcome, tier null); route report in finally guards on tier being resolved
- Verified 2026-07-13 (toy repo, two runs): full run to merge-request logged one line to the default path with outcome "completed" and all six stages model-attributed including the route pseudo-stage ($1.13); manual --stages plan run logged to a DEVPIPE_RUN_LOG override path with outcome "halt: open questions in requirements.md", manualStages ["plan"], and left the default log untouched ($0.13)
- Found in passing: the first verification run exposed the OPEN-1: gate bypass (fixed under 0001's decision log — markerLinePattern); both toy plan runs numbered their markers, so the tolerance is load-bearing, not defensive
