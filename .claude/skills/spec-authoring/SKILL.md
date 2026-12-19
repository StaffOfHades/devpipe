---
name: spec-authoring
description: How to write and maintain spec documents in specs/. Use whenever creating or updating requirements, research notes, decision logs, or plans. Specs are the durable memory of this system — decisions live in files, not in context.
---

# Spec Authoring

Specs are the single source of truth. Anything decided must be written down; anything written down must not be re-derived.

## Directory layout

Each unit of work gets `specs/NNNN-slug/` containing:

- `requirements.md` — goal, acceptance criteria, constraints, out-of-scope, open questions
- `research.md` — relevant files with line refs, existing patterns, integration points, risks
- `solution.md` — build verdict, archetype solutions each committed to its priority ordering, and the DECIDED choice
- `plan.md` — tdd stage (standard and deep runs): each acceptance criterion mapped to tests (file and test name) or a one-line untestable reason, then the implementation outline
- `implementation-notes.md` — decision log of implementation: decisions and departures as DECIDED: lines, no narration (named plan.md before specs/0010)
- `review.md` — findings and a VERDICT line

## Rules

1. Terse over thorough. Decisions and constraints, not narrative. A future agent should extract what it needs in one read.
2. Every requirement gets a testable acceptance criterion.
3. Decisions are appended with a one-line rationale: `DECIDED: <what> — <why>`. Never silently revise a prior decision; supersede it with a new DECIDED line.
4. Open questions are explicit: `OPEN: <question>`. Resolve them with DECIDED lines, never by deletion.
   Marker lines (`OPEN:`, `DECIDED:`, `NEEDS-WEB:`, `VERDICT:`) are machine-parsed gates: the bare marker
   starts the line, colon attached. `DECIDED (2026-10-30):`, `OPEN -`, `NEEDS_WEB` are not markers to
   the code, only to a human reader; the format lint (after every stage, again at archive) flags them. A numbered suffix
   (`OPEN-1:`) is tolerated but not preferred. A question or decision
   may wrap across lines, but the resolving `DECIDED:` must directly follow its question's block (at most
   one blank gap) — a DECIDED elsewhere in the document does not resolve it. The converse binds too: a
   `DECIDED:` placed directly under a question is read as its answer, so never put an unrelated decision
   there. Keep decisions in their own section and open questions in a final section of their own.
   One marker to a line: a marker line that names a second marker outside a code span — `OPEN: postgres,
   or is that DECIDED: already?`, a `DECIDED:` answer that mentions the OPEN: it closes — is invalid: the
   question stays open, the decision decides nothing. Name the other marker in backticks or without its colon.
   The verdict stands alone on its line, `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`: not in a list
   item, not followed by the other verdict's name ("all REQUEST_CHANGES findings resolved" voids it).
   A marker word never opens a wrapped continuation line: the lint reads every line start, indented or
   not, so a wrap beginning `DECIDED supersedes` is flagged as a marker inside a wrapped sentence — reflow the wrap.
   Nor does one open a line or bullet as a label: `- DECIDED inclusive bounds: honoured` is flagged
   too — write `- The DECIDED inclusive bounds hold`.
5. Reference code as `path/to/file.ts:123`. No fenced blocks of any kind in working spec documents —
   not code, not command output, not logs: summarize what output showed in a line instead.
6. Check earlier specs in `specs/` for conflicting or related decisions before writing new ones.
7. Hard cap 160 lines per document. If you exceed it, you are narrating instead of specifying.

## Committed summary

`specs/NNNN-slug.md` is the one document that ships with the code. The folder above never reaches the
branch, but it is not thrown away: publishing archives a draft copy with its git history, and once the
MR merges `devpipe cleanup` refreshes that archive, adds `cleanup.md` as the final record and lints it
against the rules above (warn-only); later tooling mines the archive for lessons — so write the working
documents as the record they are.
The summaries form an Open Knowledge Format bundle (OKF 0.2) rooted at `specs/`: each file is one
concept, its path its identity, `specs/index.md` the reserved listing. Start the summary with YAML
frontmatter and nothing else before it:

```yaml
---
type: feature-summary
title: <the change, as a noun phrase>
description: <one line: what changed and why>
tags: [<3-6 short lowercase strings>]
---
```

Then the body: goal, the DECIDED: lines that shaped the change, the chosen solution and why, deferred
items, how it was verified. Under 60 lines. Provenance fields (`generated`, `sources`) are added by
devpipe afterwards — never write them yourself. Link related summaries as `[title](./NNNN-slug.md)`.
