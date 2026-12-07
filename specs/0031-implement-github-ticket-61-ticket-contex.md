---
type: feature-summary
title: Ticket context summary and remote-link cap for --issue runs
description: Large --issue tickets get a condensed issue-summary.md from one tool-less model call, and recorded remote links are capped at 20.
tags: [issue-intake, ticket-context, router, remote-links, summary]
generated:
  by: devpipe/merge-request
  at: "2026-12-07T17:12:39.158Z"
sources:
  - "#61"
---

# Ticket context summary and remote-link cap for --issue runs

Builds on [Ticket context fetch for --issue runs](./0030-implement-github-ticket-27-fetch-ticket-.md) and [Router rates the ticket text on --issue runs](./0022-implement-github-ticket-25-router-rates-.md).

## Goal

A large `--issue` ticket (with its linked and child tickets) gets a condensed `issue-summary.md` that the router rates; plan skips it and reads the record. The full record, `issue.md`, stays the authority. Remote links recorded in `issue.md` are capped at 20: one bot-heavy GitHub ticket recorded 53 URLs and a 90 KB record.

## Decisions

DECIDED: the summary is input, never authority — issue.md stays the record plan trusts; the router's 20000-char head is unchanged.
DECIDED: plan skips issue-summary.md — it still had to read the whole record, so the summary only added tokens (owner, 2026-12-07); an escalation ladder over the summary is #63.
DECIDED: the summary writes all six sections in order, an empty one as exactly "None." — a missing section can't be told from a skipped one; the summary eval checks the shape, never a run gate (owner, 2026-12-07).
DECIDED: URLs stay recorded, never followed — following one still needs per-URL owner approval.
DECIDED: the summary runs once, after the run starts and before routing, on fresh runs only — the router reads its output, so the summary's model cannot be routed.
DECIDED: sonnet at every tier, default effort, no tools — better synthesis than Haiku at well under Opus cost.
DECIDED: the trigger is size alone — issue.md and issue-extras.md together over 10000 characters; a link on a small ticket no longer triggers, since small inputs gain least and struggle most with the 66% limit (owner, 2026-12-07).
DECIDED: the summary may be at most 66% of issue.md plus issue-extras.md by characters — over that, the file is written and committed, and the run halts so the owner can trim it before resuming.
DECIDED: a failed or empty summary call prints one line and routes on issue.md alone; a usage limit halts and an interrupt exits, as in routing.
DECIDED: remote links keep 20 in full; ranking picks the survivors (tracker-stored, body, comments newest first) but they render in fetch order, so links at or under 20 keep today's bytes.
DECIDED: the 50-comment cap stays; every cap hit is logged with its omitted count so a later change can be driven by data.
DECIDED: the router reads the summary under a `Ticket summary:` label plus one prompt sentence — a summary has no body for "rate the ticket's body" to point at.
DECIDED: without a summary the router rates issue.md followed by issue-extras.md's child sections, parsed from the file — a child can hold the ticket's work, while a linked ticket's body made the router report too much context and its relation line is already in issue.md (owner, 2026-12-07).

## Chosen solution

A new `src/ticketSummary.ts` shaped like the router: one `query()` with no tools and no MCP server, a fixed model constant, and code writing the text. A typed ticket-context record carries the trigger and cap counts from fetch to the run log. Plan gets one static line telling it to skip the summary, and the summary eval plus a router eval cover the prompts. Rejected: a shared query-loop helper (a router refactor for about 30 duplicated lines), regex-parsing issue.md for triggers (a ticket body can spoof it), and routing the summary's model (the router reads the summary).

## Deferred and follow-ups

- Plan reading the summary as an escalation ladder over the record (#63); stages after plan.
- Following remote links; a second routing on requirements.md after the plan gate.
- Raising the spec-authoring 120-line cap — its own change (skill, lint, format version).
- Whether the 50-comment cap should drop once a summary exists — decide from logged cap hits.
- Known limit: a write or commit error after the summary call is logged as "interrupted" in the run log.
- GitLab and Jira ticket paths: live verification stays open in docs/open-items.md.

## Verification

- 2026-12-07, unit: `npm test` green, 398 pass, 0 fail. Covers the size trigger at and over 10000 combined characters, the skip paths, the summary's shape, router input with and without issue-extras.md and its child-section parse, the cap under, at and over 20 with ranking and the omitted line, summary failure and halt paths, the integer 66% check, router input, cap logging and resume.
- 2026-12-07, paid evals at e4aa65a: router 8/8 pass (5 exact, 3 over by one; router-ticket-summary-understates picked deep for standard). summary-keeps-comment-decisions failed 3/3 — twice on the required phrase "restart" (the open question was kept, reworded), once at 73% of its input, over the 66% limit, with an invented open question.
- 2026-12-07, after tightening prompts/issue-summary.md (no invented questions, no empty sections, a one-third target) and swapping "restart" for "corrupt" in the eval: summary-keeps-comment-decisions passed 3/3 twice, the last three at 49.5–55.1% of the input.
- 2026-12-07, with all six sections required: one rule against repeating facts across sections was needed (without it, 2 of 3 runs went to 66.5% and 67.4%); after it, summary-keeps-comment-decisions passed 6/6 at 56.3–62.0%. The shape check fails 8 of the 9 summaries recorded earlier that day.
- 2026-12-07, router reading issue-extras.md: router evals 10/10 pass (7 exact, 3 over by one), with two new ones. router-ticket-work-in-children (an umbrella ticket with two trivial children) rated deep 3/3 without its extras and trivial 3/3 with them; router-ticket-linked-context-only (a one-function ticket linked to a cross-cutting one) rated trivial but reported too much context; with only child sections reaching the router it reported enough, and router evals passed 10/10 (9 exact, 1 over by one).
- Not verified live: the summary call against the real Claude CLI (only a fake binary ran), plan skipping the summary (no stage eval has one), and the 66% limit on real tickets.
