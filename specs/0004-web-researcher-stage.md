---
type: feature-summary
title: Web researcher bench stage
description: A web-enabled specialist stage, off the default path, that runs only when plan or research emits a NEEDS-WEB line or when invoked by hand.
tags: [web-research, bench-stage, gate-markers]
sources:
  - "#7"
---

# Web researcher bench stage

Full spec: #7. Shipped 2026-07-13, verified live on the toy repo ($0.59).

## Goal

Establish the bench-specialist pattern: a narrow stage invoked by gate markers or by hand, so the main
stages never carry tool schemas they rarely need.

## Decisions

DECIDED: web access is a tool grant on a separate stage (WebSearch, WebFetch, Read, Write) writing web-research.md under 100 lines with source URLs.
DECIDED: plan and research may emit NEEDS-WEB: lines; the transition table routes to web-research, then re-enters the emitting stage.
DECIDED: NEEDS-WEB: resolves exactly like OPEN:, by a following DECIDED: line, through one shared parser.
DECIDED: re-entry is capped at 1 per emitting stage per run; a second round warns and continues.
DECIDED: the NEEDS-WEB edge is checked before the OPEN gate — web answers may resolve the human's questions.
DECIDED: plan and research prompts state outright that they have no web access — a stage once fabricated a web citation instead of emitting the marker.
DECIDED: web-research is reachable through --stages web-research but is not a --from target.

## Later changes

- --stages runs gained the NEEDS-WEB edge on 2026-11-14 (#3).
- The solution stage has no NEEDS-WEB edge ([Solution stage](./0010-solution-stage.md)).
