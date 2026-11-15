---
type: feature-summary
title: Tracker write paths
description: A tracker abstraction separates where tickets live from where code lives; devpipe tickets breaks a doc into tickets, and --issue runs leave a note on their ticket.
tags: [tracker, tickets, jira, github-issues]
sources:
  - "#16"
---

# Tracker write paths

Full spec: #16. Shipped 2026-07-28, verified live on GitHub Issues (~$1.56); glab, Bitbucket and Jira code-complete but untested.

## Goal

devpipe writes to the ticket tracker, not just reads from it, and a Jira ticket can drive a run on a GitHub repo.

## Decisions

DECIDED: src/tracker.ts owns fetch, create, comment, transition and link behind one interface; the .devpipe.json tracker key wins, else the forge's native issues.
DECIDED: --issue resolves through the tracker, not the forge.
DECIDED: the agent never writes to the tracker; every tracker write is deterministic code parsing an artifact a human could have edited first.
DECIDED: devpipe tickets doc-path writes tickets.md (interactive in a TTY); --post is the separate, idempotent publish that resolves PARENT: and RELATES: title references.
DECIDED: on --issue runs the merge-request stage writes ticket-note.md; code appends the MR link when publishing.
DECIDED: publishing the note is configured by publishOnMergeRequest, overridden per run by --publish-ticket or --no-publish-ticket; unconfigured, the run prints the one-shot devpipe ticket-note command.
DECIDED: Jira is REST API v2 via curl with JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN; transitions come from tracker config.
DECIDED: forge issues get a note only — closing stays with the forge's closes-on-merge link.
