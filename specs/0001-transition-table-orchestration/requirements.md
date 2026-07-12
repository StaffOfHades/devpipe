# Transition-table orchestration

## Goal
Replace the linear stage loop in src/pipeline.ts:82 with a deterministic transition table over machine-readable stage outputs. Non-linearity (gates, feedback edges, halts) becomes guarded transitions in code — never an agent router. Subsumes old roadmap item 3 (review loop). Also fixes mechanical defects found in the 2026-07-11 verification run.

## Acceptance criteria
- [ ] runPipeline walks a transition table: stages emit marker lines in artifacts, code parses them and picks the next node
- [ ] OPEN: lines in requirements.md after the plan stage halt the pipeline, printing the questions and the exact resume command
- [ ] --spec NNNN-slug resumes into an existing spec directory (current resume with --stages mints a new empty dir — bug)
- [ ] Model-free validation node between implement and review runs validationCommands from .devpipe.json in the target repo; absent config skips with a printed warning
- [ ] Validation failure writes validation.md and re-enters implement with it as context, capped at 2 retries, then halts
- [ ] VERDICT: REQUEST_CHANGES re-enters implement with review.md as context, capped at 2 iterations, then halts
- [ ] merge-request stage can write its declared merge-request.md artifact
- [ ] Checkpoint commit messages use repo-relative paths
- [ ] Full run on the toy repo passes through validate and completes; halt/resume semantics exercised

## Constraints
- DECIDED: transitions keyed on marker lines (VERDICT:, OPEN:) parsed from artifacts by code — orchestration never lives in prompts (principle 4)
- DECIDED: iteration caps are hard; on cap, halt and print state — unsupervised wrong turns compound (Kiro learning)
- DECIDED: validation is plain code, no model call — mechanical checks need no judgment tokens
- DECIDED: retry context is passed by referencing artifact files in the retry prompt, never transcripts — specs are the memory
- DECIDED: .devpipe.json in the target repo holds validationCommands — target-repo config stays out of devpipe source
- DECIDED: pipeline-start tag is set only on fresh runs, not on --spec resume — the tag is the reviewer's diff base
- DECIDED: --stages remains a manual sequential mode (gates halt, no feedback edges) — it is the human-checkpoint escape hatch

## Out of scope
- Model routing/escalation (0002), interactive analyst (0003), web researcher (0004)
- Worktree isolation, prompts-to-files (roadmap)

## Open questions
- OPEN: none blocking; escalation hooks on retry edges are specified in 0002
