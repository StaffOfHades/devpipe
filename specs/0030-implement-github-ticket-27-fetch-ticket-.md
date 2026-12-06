---
type: feature-summary
title: Ticket context fetch for --issue runs
description: --issue runs record ticket comments, parent, linked and child tickets, and remote link URLs in issue.md at zero model cost, so plan sees the whole ticket.
tags: [tickets, issue-context, tracker-fetch, github, gitlab, jira]
generated:
  by: devpipe/merge-request
  at: "2026-12-05T21:08:43.257Z"
sources:
  - "#27"
---

# Ticket context fetch for --issue runs

## Goal

An `--issue` run fetches more than title and body: comments, the parent ticket, linked and child tickets (one hop each) and remote link URLs, so plan sees the whole ticket. Deterministic code, no model call, reads only, no tracker writes. Source: GitHub issue #27.

## Decisions

DECIDED: issue.md is the condensed record and issue-extras.md holds linked and child ticket bodies — plan reads one file for routing, and the overflow sits beside it.
DECIDED: the router reads issue.md only, with its 20000-char cap unchanged — comments render last, so relation lines survive the router's head-keeping slice.
DECIDED: caps stop run-off only: newest 50 comments, nine linked and nine child tickets in full, 10000 chars per body or comment — overflow is listed by reference with the tracker's true total.
DECIDED: linked tickets are native links, mentions in the ticket's own body and comments, closing PRs and MRs, and children — one hop, deduplicated by canonical reference.
DECIDED: URLs are recorded, never followed — following one needs per-URL owner approval in a later stage.
DECIDED: each tracker read is retried once; a part that still fails prints one console line and the run continues, while the ticket read stays fatal — interrupts are never retried.
DECIDED: GitHub comments come from REST, not gh's --json export — only REST gives the true total the omitted count needs.
DECIDED: Jira context reads check the HTTP status, so a 404 means absent and is silent — 5xx and transport errors retry, then print the line.
DECIDED: Bitbucket gets no enrichment — Atlassian removed Bitbucket Cloud Issues and their API on 2026-08-20.
DECIDED: context is fetched once at run start and resumed runs read the files — the ticket's requirements stay fixed for the run, with no extra tracker calls on resume.
DECIDED: a summary step runs after both files are written as a no-op — it keeps the zero-token scope while issue-summary.md waits for its own issue.

## Chosen solution

The status-quo archetype with one change: Jira context reads use a status-aware request. It reuses the existing gh, glab and curl CLIs and argument-array calls, adds no new file, and meets every acceptance criterion. Quick-and-dirty and cheap-and-efficient each fall short of at least one criterion. Robust meets them all, but adds two new files and about a day for typed absence and gh-release independence, which no criterion requires. All context code lives in `src/tracker.ts`; `src/forge.ts` and review's linked-issue fetch are unchanged.

## Deferred

- issue-summary.md: a model-written synthesis at run start, with its own matrix row, prompt and eval.
- Bitbucket: drop or redirect its tracker path to Jira.
- Following recorded URLs, behind per-URL owner approval, in research or web-research.
- GitLab and Jira lists past 100 children: counted in the omitted line, not listed by reference.
- Router cap: raised only if enriched issue.md routinely exceeds 20000 chars.
- Out of scope: linked tickets' own comments, links and parents; attachments, labels and assignees; enriching review, tickets and the eval fixtures.

## Verification

Unit, 2026-12-05: npm test passes, 345 tests with 0 failing, including the stubbed GitHub and GitLab CLI suites and a GitLab overflow test.

Live, 2026-12-05, gh 2.106.0, read-only, the branch's own `fetchTrackerTicket` against real issues:

- Node keys: blockedBy, blocking, parent and subIssues nodes carry number, title and url; closedByPullRequestsReferences entries carry number, url and repository but no title. Absent parent is null, empty subIssues `{nodes: [], totalCount: 0}`.
- End to end on devpipe #53 and cli/cli #14510 and #10093: parent, children, blocked-by, closing PR, mentions, comments and issue-extras.md render with no failure line.
- Comment paging on cli/cli #13840 (151 comments): 101 omitted, and the 50 kept match the newest 50 from full REST pagination, oldest first.
- gh's unknown-field rejection reads `Unknown JSON field: "…"`, the text the per-field fallback matches.

## Untested

- GitLab and Jira: never run live; request and response shapes are stub assumptions.
- Jira: search/jql with fallback to search on Server and Data Center is unverified.
- Every UNCONFIRMED endpoint shape from web research is a stub assumption, listed in docs/open-items.md.
