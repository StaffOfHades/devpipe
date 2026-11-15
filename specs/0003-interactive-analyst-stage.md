---
type: feature-summary
title: Interactive analyst stage
description: The plan stage becomes a terminal conversation the human steers and approves; autonomous stages stay silent and halt only on gates.
tags: [interactive, plan-stage, streaming-input, human-in-the-loop]
sources:
  - "#6"
---

# Interactive analyst stage

Full spec: #6. Shipped 2026-07-13 (code + scripted pty test).

## Goal

Two interaction tiers: judgment-heavy stages are conversational — nudge, adjust, approve inside the stage
session — while autonomous stages halt only on tripped gates.

## Decisions

DECIDED: streaming-input query() with an async-generator prompt; a turn counter gates the readline prompt on each result message.
DECIDED: the conversation lives inside the stage boundary; orchestration reads only the artifact and the transcript is discarded.
DECIDED: anything decided in conversation lands in requirements.md as DECIDED: lines.
DECIDED: interactivity is a per-stage property; plan was the first stage to enable it.
DECIDED: interactive runs require a TTY on stdin; otherwise the stage runs headless, so cron and CI never hang.
DECIDED: approval does not bypass deterministic gates — the OPEN gate still runs after an approved session.
DECIDED: --no-interactive keeps the headless behavior.

## Later changes

- The solution stage is interactive too ([Solution stage](./0010-solution-stage.md)).
- The prompt follows the document: approve is offered only for a written document with nothing open (#3).

## Verification

Full loop verified under piped stdin and a pty; the owner has not yet run a real-terminal session.
