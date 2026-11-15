---
type: feature-summary
title: Escalation permission gating
description: Auto-escalation is capped at one rung above the run's starting model and never enters fable; further rungs halt for approval through --implement-model, and --retry-context makes declining usable.
tags: [escalation, models, approval, routing]
sources:
  - "#19"
---

# Escalation permission gating

Full spec: #19. Landed 2026-08-20 as a retroactive spec; supersedes the unconditional climb in [Model routing and escalation](./0002-model-routing-and-escalation.md).

## Goal

Cap what escalates automatically, make expensive crossings a human decision, and make declining an
escalation as usable as approving it.

## Decisions

DECIDED: fable is the ladder's escalation-only top rung, never a routed default; a unit test asserts no stage and tier routes to it.
DECIDED: auto-escalation is capped at one rung above the run's starting implement model.
DECIDED: no step enters fable automatically, even when it is the first rung up.
DECIDED: the approval mechanism is the halt/resume loop — the printed resume command carries --implement-model as the approval; it works headless.
DECIDED: --implement-model doubles as a direct override, and an overridden model gets zero automatic rungs.
DECIDED: policy is hardcoded, not .devpipe.json config, until a real need appears.
DECIDED: declining is first-class through --retry-context, which feeds the halt's failure report to the resumed implement.
DECIDED: the validation-cap halt rewrites validation.md with the final attempt's report, so a resume never sees stale failures.
DECIDED: --issue and --implement-model survive every later halt's resume command; --retry-context is consumed once.

## Later changes

- Implement retries once on the same model before the approval halt (#3).
- The fable rung is claude-fable-5-2 since 2026-11-09.
