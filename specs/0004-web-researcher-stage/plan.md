# Plan — web researcher bench stage

Running decision log, implementation 2026-07-13.

- DECIDED: extractUnresolvedOpenQuestions generalized to extractUnresolvedMarkerLines(text, marker) — NEEDS-WEB: resolves exactly like OPEN:, by a following DECIDED: line, one parser for both
- DECIDED: the retry-context mechanism from 0001 generalized from implement-only to any node — the transition loop sets retryContextFileName and re-enters the emitting node; plan and research gain buildRetryPrompt for the web-research.md fold-in
- DECIDED: retry re-entries always run headless, even for interactive stages — the fold-in is mechanical, not a judgment conversation
- DECIDED: web-research is in pipelineStages (so --stages web-research works) and in PipelineNodeName, but not in pipelineNodeNames — it is not a --from resume target because its return edge depends on which stage emitted the marker
- DECIDED: the NEEDS-WEB edge is checked before the OPEN gate — web research may resolve questions the human would otherwise be asked; the OPEN gate then runs on the updated document
- DECIDED: on a second round of NEEDS-WEB lines from the same stage, print a warning and continue — the cap is 1 per emitting stage per run (0004 AC); a question the web could not answer once will not be answered by asking again
- DECIDED: plan and research system prompts teach the marker ("add NEEDS-WEB: <question> instead of guessing") — a gate nobody emits is dead code
- DECIDED: manual --stages mode has no web-research edge, consistent with 0001 (manual mode has no feedback edges); the human sequences it explicitly
- DECIDED: plan/research prompts state "you have no web access and cannot fetch URLs" outright — the first live test showed sonnet fabricating a web citation ("fetched 2026-07-13" with no fetch tool) rather than emitting the marker; naming the incapability beat instructing the alternative
- Verified 2026-07-13 (toy repo, $0.59): plan emitted NEEDS-WEB, web-research answered with cited sources (nodejs.org schedule.json) in 23 lines, plan re-entry resolved the marker with a DECIDED line, and the OPEN gate then halted as instructed
