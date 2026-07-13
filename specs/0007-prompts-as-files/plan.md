# Plan — stage system prompts as files

Running decision log, implementation 2026-07-13.

- DECIDED: seven files — six agent stages plus router.md; the router prompt is refined like any stage prompt (the $0.18 runaway incident was fixed by prompt wording), so it moves too
- DECIDED: prompt builders stay in stages.ts — they interpolate spec paths per run; moving them would mean templating in markdown, which trades a TS literal for a worse DSL
- DECIDED: resolution via `new URL("../prompts/<name>", import.meta.url)` in src/prompts.ts — cwd-independent, works from dist/ without a copy step because prompts/ sits beside dist/ in the repo
- DECIDED: readFileSync at module import, trim, no cache, no hot reload — prompts change between runs, not during them; a missing file throws at import with the resolved path
- DECIDED: file content is the whole system prompt — no frontmatter, no placeholders; anything conditional belongs in the builders
- Verified 2026-07-13 (token-free): all seven loaded prompts whitespace-normalized-equal to the HEAD literals (extracted from git show), loading exercised from a foreign cwd against dist/, missing-file error carries the resolved path; no paid run needed for a byte-preserving refactor
