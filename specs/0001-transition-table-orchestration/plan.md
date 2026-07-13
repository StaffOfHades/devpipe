# Plan — transition-table orchestration

Running decision log, implementation 2026-07-11.

- DECIDED: resume is --spec NNNN-slug plus --from <node>, running the full state machine from that node — --stages stays a separate manual sequential mode, so gated resumes still pass through validate (src/index.ts, src/pipeline.ts:171)
- DECIDED: --from requires --spec — resuming a node without its spec directory is meaningless
- DECIDED: runStage takes the prompt as an argument instead of building it internally — the transition loop chooses between buildPrompt and buildRetryPrompt (src/pipeline.ts:109)
- DECIDED: retry caps are per-run totals (2 validation retries, 2 review iterations), not per-edge counters — simpler state, same protection (src/pipeline.ts:27)
- DECIDED: validation failure output is persisted to validation.md (last 50 lines per failed command) and referenced by the retry prompt — specs are the memory, transcripts are not
- DECIDED: missing or malformed .devpipe.json skips validation with a printed warning rather than failing — target repos opt in
- DECIDED: review.md with no VERDICT line halts for the human instead of guessing — an unreadable gate is a tripped gate
- DECIDED: halt messages print the exact resume command including the task description — the human should never reconstruct state
- DECIDED: merge-request gains Write and its prompt writes merge-request.md before pushing, and still writes it when no remote exists — the declared artifact must always be producible
- DECIDED: checkpoint and audit paths are relativized against the target repo root only when absolute — hook input paths arrive absolute from the SDK
- DECIDED: index.ts prints "Run finished" not "Pipeline complete" — a halt also ends a run
- DECIDED: an OPEN: line counts as unresolved only when the next non-blank line is not a DECIDED: line — spec-authoring resolves questions by appending DECIDED:, never by deletion, so the gate must honor that format (src/pipeline.ts:34, found 2026-07-12 when a plan-stage spec with inline resolutions still tripped the halt)
- DECIDED: marker parsing tolerates a numbered suffix (OPEN-1:, DECIDED-1:, NEEDS-WEB-2:) via a shared markerLinePattern — found 2026-07-13 when a plan stage wrote OPEN-1: and the exact-prefix gate silently passed, spending $0.90 implementing without the human's answer; models number their markers naturally, so the parser must absorb it (src/pipeline.ts markerLinePattern)
