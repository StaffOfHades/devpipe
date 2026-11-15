---
type: feature-summary
title: Forge-agnostic issue intake and merge requests
description: --issue pulls a GitHub, GitLab or Bitbucket issue into the run by deterministic code, and the merge-request stage drops the GitLab MCP for the forge CLI ladder.
tags: [forge, issues, merge-request, github, gitlab, bitbucket]
sources:
  - "#11"
---

# Forge-agnostic issue intake and merge requests

Full spec: #11. Shipped 2026-07-13; gh verified live, glab and Bitbucket code-complete but untested.

## Goal

devpipe works the same against GitHub, GitLab and Bitbucket, with no forge-specific MCP servers.

## Decisions

DECIDED: issue intake is plain code, not an agent stage — a fetch failure aborts before the router spends anything.
DECIDED: forge detection is the .devpipe.json forge key, else the origin remote host; the host is extracted before matching.
DECIDED: --issue writes issue.md into the spec folder and derives the task description from the issue title; extra CLI text appends as additional instructions.
DECIDED: the GitLab MCP is gone; the forge CLI ladder (gh, glab, Bitbucket REST via curl) is the one path, with no per-turn schema cost.
DECIDED: auth is the CLI's own login state or Bitbucket env credentials; devpipe stores none.
DECIDED: runPipeline's trailing positional flags collapse into RunPipelineOptions.

## Later changes

- --issue resolves through a tracker abstraction, so Jira can drive a run ([Tracker write paths](./0013-tracker-write-paths.md)).
- Push and MR creation moved from the stage into deterministic code ([Local working specs](./0017-local-working-specs.md)).
