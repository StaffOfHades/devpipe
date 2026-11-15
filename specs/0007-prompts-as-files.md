---
type: feature-summary
title: Stage system prompts as markdown files
description: Stage and router system prompts move from string literals in src/stages.ts to prompts/<stage>.md, loaded relative to the devpipe install.
tags: [prompts, portability, refactor]
sources:
  - "#10"
---

# Stage system prompts as markdown files

Full spec: #10. Shipped 2026-07-13 (token-free verification).

## Goal

Prompts become diffable, portable across harnesses and refinable without touching orchestration code.

## Decisions

DECIDED: one file per agent stage plus router.md; the file content is the whole system prompt — no frontmatter, no placeholders.
DECIDED: prompt builders stay in TypeScript — they interpolate per-run spec paths; templating in markdown would be a worse DSL.
DECIDED: prompts resolve through import.meta.url, so any working directory loads them; a missing file throws at import with the resolved path.
DECIDED: loaded synchronously at import with no cache and no hot reload — prompts change between runs, not during them.
DECIDED: the move was byte-preserving modulo wrapping; no wording changed.

## Verification

All seven loaded prompts compared equal to the previous literals after whitespace normalization; loading was
exercised from a foreign working directory against dist/.
