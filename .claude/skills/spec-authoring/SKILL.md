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
- `implementation-notes.md` — running decision log written during implementation (named plan.md before specs/0010)
- `review.md` — findings and a VERDICT line

## Rules

1. Terse over thorough. Decisions and constraints, not narrative. A future agent should extract what it needs in one read.
2. Every requirement gets a testable acceptance criterion.
3. Decisions are appended with a one-line rationale: `DECIDED: <what> — <why>`. Never silently revise a prior decision; supersede it with a new DECIDED line.
4. Open questions are explicit: `OPEN: <question>`. Resolve them with DECIDED lines, never by deletion.
   Marker lines (`OPEN:`, `DECIDED:`, `NEEDS-WEB:`, `VERDICT:`) are machine-parsed gates: the bare marker
   starts the line. A numbered suffix (`OPEN-1:`) is tolerated but not preferred. A question or decision
   may wrap across lines, but the resolving `DECIDED:` must directly follow its question's block (at most
   one blank gap) — a DECIDED elsewhere in the document does not resolve it. The converse binds too: a
   `DECIDED:` placed directly under a question is read as its answer, so never put an unrelated decision
   there. Keep decisions in their own section and open questions in a final section of their own.
5. Reference code as `path/to/file.ts:123`, never by pasting code blocks into specs.
6. Check earlier specs in `specs/` for conflicting or related decisions before writing new ones.
7. Hard cap 120 lines per document. If you exceed it, you are narrating instead of specifying.
