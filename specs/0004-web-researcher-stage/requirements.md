# Web researcher bench stage

## Goal
A rarely-used specialist stage with web access, kept off the default pipeline shape. Establishes the bench-specialist pattern: narrow stage definitions invoked by gate markers or by hand, so the main stages never carry tool schemas they rarely need.

## Acceptance criteria
- [ ] New stage definition: tools WebSearch, WebFetch, Read, Write; artifact web-research.md; not in the default pipeline shape
- [ ] research and plan stages may emit NEEDS-WEB: <question> lines; the transition table routes to web-researcher, then re-enters the emitting stage with web-research.md on disk
- [ ] Re-entry after web research is capped at 1 per emitting stage — no research loops
- [ ] Human can invoke directly via --stages web-research
- [ ] web-research.md contains findings with source URLs, under 100 lines

## Constraints
- DECIDED: web access is a tool grant, not a model property — a separate stage exists so research does not pay web-tool schema tokens every turn (principle 2)
- DECIDED: invocation is gate-marker or human only — never always-on (bench specialist, interns model)
- DECIDED: default model sonnet — retrieval and synthesis, not deep judgment

## Out of scope
- Other bench specialists (this spec establishes the pattern; each new one gets its own spec)
- Search MCP servers (principle 3)

## Open questions
- OPEN: whether NEEDS-WEB questions should also halt for human review before spending web-research turns — decide after observing a few gate-triggered runs
- Depends on 0001 (transition table provides gate-marker routing).
