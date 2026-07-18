# Requirements — standalone review entry

Goal: `devpipe review <MR-ref>` reviews an existing merge request — own or a
teammate's — using the existing review stage with no context beyond the MR, the
code, linked tickets, and repo docs. Deterministic code fetches everything; the
reviewer never assumes unstated intent; findings land back on the MR.

## Acceptance criteria

- AC-1: `devpipe review <MR-ref>` is a CLI subcommand (like `eval`), run from
  inside a repo with a detectable forge. MR-ref accepts a number or full URL.
- AC-2: all MR context is fetched by deterministic code, zero agent tokens:
  title, description, author, base/head refs, diff stat into `mr.md`; issue
  references parsed from the MR description (closes/fixes/refs patterns) and
  fetched via the existing forge issue path into `issue.md`.
- AC-3: the MR head is checked out in a per-review worktree (reuse worktree
  machinery, naming distinct from `devpipe/NNNN-slug` run branches) so the
  reviewer reads full code, not just the diff. Base ref is fetched too; the
  reviewer diffs base...head with git. GitHub cross-fork PRs work via the
  pull/N/head ref. The user's checkout is never touched.
- AC-4: the existing review stage definition and system prompt are reused
  unchanged. A standalone prompt builder replaces the pipeline one: it states no
  requirements/solution/implementation-notes documents exist, the divergence
  check is inapplicable, and unverifiable intent must surface as a question in
  the findings — never as an assumption. Verdict line still required.
- AC-5: the review workspace (mr.md, issue.md, review.md, complexity.md) lives
  outside the target repo under `~/.devpipe/reviews/`; the checkpoint hook is
  not installed — a standalone review must commit nothing to the MR branch.
- AC-6: findings are posted back to the MR per the posting decision (OPEN-1/2
  below); the local review.md path is always printed regardless.
- AC-7: the run appends a runs.jsonl entry: outcome records the verdict, stage
  cost/turns/duration as usual, manualStages-style marker distinguishing it
  from pipeline runs.
- AC-8: model routing uses the normal Haiku router fed the MR title,
  description, and diff stat; complexity.md in the review workspace overrides
  on re-run, matching pipeline behavior.
- AC-9: verified live against a real GitHub PR on this machine; glab and
  Bitbucket paths follow the same ladder, code-complete but untested (no local
  credentials), matching the forge.ts status quo.

## Constraints

- Forge access only via the existing CLI ladder (gh / glab / Bitbucket curl);
  no MCP servers, matching specs/0008.
- Review stage tools unchanged: Read, Glob, Grep, Bash, Write; no Edit.
- No new marker types; VERDICT: line semantics identical to the pipeline.
- Posting (any outward write to the forge) happens in deterministic code after
  the stage completes, gated on the VERDICT line — the agent never posts.

## Out of scope (v1)

- Reviewing a local branch or commit range with no forge MR.
- CI/pipeline status checks on the MR.
- Ticket state transitions or notes (specs/0013 territory).
- Re-review flows tracking previously posted findings.

## Open questions

OPEN-1: Posting default — flag, prompt, or automatic?
DECIDED: `--post` flag only, and structurally two-step — `devpipe review <ref>`
only writes review.md locally; `--post` is a separate invocation that publishes
the existing review.md and never runs the stage, so a human read (and optional
edit) sits between review and publish in every environment, TTY or headless.

OPEN-2: Plain comment or formal review action?
DECIDED: plain comment by default; `--formal` (valid only with `--post`) maps
the VERDICT line to the forge's formal action (gh pr review approve /
request-changes; glab approve with note fallback for request-changes;
Bitbucket approve / request-changes endpoints). Both forms publish only a
review.md a human has had in hand, per OPEN-1.

OPEN-3: Comment granularity?
DECIDED: single summary comment in v1 — review.md posted as one body with
file:line references inside; inline diff comments are forge-specific and
deferred until real usage asks for them.
