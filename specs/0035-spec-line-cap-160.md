---
type: feature-summary
title: Spec document line cap raised to 160
description: Working spec documents and review map files may run to 160 lines instead of 120, and the spec format version is 3.
tags: [spec-format, line-cap, spec-authoring, review-map]
generated:
  by: claude-code
  at: "2026-12-17T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/blob/master/src/specification/specFormat.ts"
---

# Spec document line cap raised to 160

Builds on [Review writes a tiered map](./0024-implement-github-ticket-44-review-writes.md).

## Goal

Stages kept writing up to the 120-line cap: in the archive and live worktrees, 11 of 17 requirements.md, 10 of 16 solution.md and 8 of 27 review.md files sat between 100 and 120 lines. Written by hand in a Claude Code session and committed straight to master: no spec issue, no working spec folder, no merge request.

## Decisions

DECIDED: `specDocumentLineCap` is 160 — only five documents ever passed 120 (144, 185, 208 and 340 lines the longest), so 160 gives room and keeps the pressure to stay terse.
DECIDED: `specFormatVersion` is 3 — the cap is a mechanical rule of the spec-authoring skill; archived runs keep the version they were written under.
DECIDED: the review-map halt moves to 160 with it — one constant, one rule; no map file has passed 49 lines, and a separate map cap would need a lint that tells map files apart.
DECIDED: no regression eval — no task meaningfully fails at 120 and passes at 160; the stage prompts read the constant.

## Verification

- 2026-12-17, unit: `npm test` green, 415 pass, 0 fail.
- Not verified live: no run has written a document under the new cap.
