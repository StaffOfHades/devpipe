# Plan — interactive analyst stage

Running decision log, implementation 2026-07-13.

- DECIDED: streaming-input query() with an async-generator prompt in src/interactive.ts; the generator yields the initial prompt, then alternates waiting for the turn's result message and asking the human via readline — no permission-callback machinery needed
- DECIDED: turn synchronization is a counter turnstile (completedTurnCount vs consumedTurnCount with a single notify resolver) — immune to the result-arrives-before-wait race a resolver queue would have
- DECIDED: the human types "approve" to end the session; empty input re-asks; any other text becomes the next user turn — one keyword, no menu
- DECIDED: interactive runs additionally require process.stdin.isTTY — a non-TTY invocation falls back to headless silently even without --no-interactive, so cron/CI can never hang on a prompt
- DECIDED: assistant text blocks are printed as they arrive; tool activity is not — the human sees the proposal and questions, not the mechanics
- DECIDED: the OPEN: gate still runs after an approved interactive plan — approval does not bypass deterministic gates; resolve OPENs in conversation and the model records the DECIDED lines
- DECIDED: two teardown guards stay in — a post-approval catch around the message loop and a process-level filter for the SDK's "Operation aborted" unhandled rejection; the race only reproduced with pre-buffered scripted input, but the guards are cheap and swallow nothing before approval. Revisit on SDK upgrade
- Verified 2026-07-13: full loop (draft → summary with concerns/questions → human reply folded in → approve → clean exit) under piped stdin and under a pty with human-paced input; live plan-stage run on the toy repo produced a genuinely conversational analyst (surfaced modulo sign-semantics ambiguity unprompted). Crashes reproduce only when replies are buffered into stdin before the session starts, which a human cannot do
