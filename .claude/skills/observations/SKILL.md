---
name: observations
description: How to record friction or surprising behavior in devpipe itself — a gate, a missing tool, an ambiguous prompt, emergent behavior — as one line in the working folder's observations.md. Use whenever devpipe's own harness gets in the way of the task, never for the target repository's code.
---

# Observations

devpipe runs you inside a harness: stage prompts, skills, tool allowlists, write scopes, gates. When that harness gets in your way, write it down in `observations.md` in your working folder (the folder your prompt names). devpipe collects every new line into its observations log after your stage ends; the human reads that log and decides what becomes an issue. You never file anything.

## What counts

An observation is about devpipe itself, not about the repository you are changing:

- gate friction: a gate or cap halted or nearly halted work that was correct
- a missing or denied tool: a write scope, Bash deny rule or missing binary forced a workaround
- prompt or skill ambiguity: two instructions conflict, or one can be read two ways
- emergent behavior: devpipe did something no prompt or doc describes

A devpipe friction an earlier stage left in its artifact (a "Follow-ups" or "Notes" line about devpipe) counts too: record it in one line and do not carry it into your own artifact.

Not an observation: a bug, risk or follow-up in the target repository's code. Those stay in your output artifact as findings, follow-ups or open questions, as before.

## Where it goes

- Append to `observations.md` in your working folder; create it if absent. Never rewrite or delete an existing line, yours or anyone's.
- Never put an observation in your output artifact (requirements.md, solution.md, review.md …). Artifacts are archived, and a note about devpipe there goes unseen.
- Keep writing your artifact as usual: recording an observation never replaces finishing the task, and never halts the run.

## Entry template

One entry per line, no headings, no blank-line paragraphs, no fenced blocks:

- `<area>: <what happened> — <why it got in the way>`

The area is one word naming the part of devpipe: gate, tool, scope, prompt, skill, router, validate, cleanup, or a stage name. Lead with the area, never with a marker word (DECIDED, OPEN, VERDICT, NEEDS-WEB): the format lint reads such a line as a marker. devpipe adds the date, spec, stage and model itself, so leave them out.

## Examples

Observations:

- `scope: implement could not write a fixture under specs/ — its write scope permits only implementation-notes.md and observations.md there`
- `prompt: the solution prompt asks for up to four archetypes and for no padding — unclear which wins on a one-line change`
- `gate: the review map's line cap halted a review of a generated lockfile — the map had nothing to say about it`

Not observations (they belong in the artifact):

- `the clamp function swaps bounds silently` — target code, a review finding
- `add retries to the HTTP client later` — target code, a follow-up

Keep it short: a handful of lines per stage at most. One sharp line beats a paragraph.
