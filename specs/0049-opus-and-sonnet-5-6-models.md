---
type: feature-summary
title: Opus and Sonnet stages on the 5.6 models
description: "The (stage, tier) table routes to claude-opus-5-6 and claude-sonnet-5-6 in place of the 5.5 models; effort, prompts, Haiku 5.5, Fable 5.2 and the escalation ladder are unchanged."
tags: [routing, models]
generated:
  by: claude-code
  at: "2026-12-26T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/issues/88"
---

# Opus and Sonnet stages on the 5.6 models

## Goal

Claude Opus 5.6 and Claude Sonnet 5.6 were released 2026-12-21 at the 5.5 prices, with an October 2026 knowledge cutoff. Every stage that ran on a 5.5 Opus or Sonnet now runs on its successor. Written by hand in a Claude Code session and committed to master: no working spec folder.

## Decisions

DECIDED: `opusModelIdentifier` is `claude-opus-5-6` and `sonnetModelIdentifier` is `claude-sonnet-5-6` (`src/routing/router.ts`). The table, the ladder and the router's own model follow from the two constants.
DECIDED: `claude-haiku-5-5` and `claude-fable-5-2` stay — both are still the latest in their lines.
DECIDED: effort stays `high` on every stage. Sonnet 5.6 defaults to `medium` where Sonnet 5.5 defaulted to `high`, so the pin now matters for all three routed models. Whether one level suits every stage is a separate question, issue 89.
DECIDED: no prompt or skill change. The 5.6 migration guides say to keep 5.5 prompts and add a snippet only where a listed behavior appears.
DECIDED: the Agent SDK stays at 0.3.310 — it accepts both identifiers.
DECIDED: unit tests that name a 5.5 identifier keep it. They are fixture data for the run log, observations and usage-limit paths, not assertions about the routed model.

## Accepted costs

- Stage prompts were tuned on earlier models. The guides list these shifts: Sonnet 5.6 works more thoroughly (about 10% more cost at default levels in Claude Code), asks more questions and sometimes makes unrequested changes; Opus 5.6 writes more concisely, may read more during research and can ask for permission more often.
- `evals/results.jsonl` holds no line for the 5.6 models until the owner runs `devpipe eval`.
- Opus 5.6 requires 30-day data retention; an account that stops meeting it gets a 400 on every Opus stage.

## Verification

- 2026-12-26, unit: `npm test` green.
- 2026-12-26, live: one tool-less `query()` per model through the installed SDK returned a result, with `modelUsage` naming `claude-sonnet-5-6` and `claude-opus-5-6`.

## Untested

- 2026-12-26: no stage, eval task or pipeline run has gone through either 5.6 model.
