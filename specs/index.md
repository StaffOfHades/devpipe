---
okf_version: "0.2"
---
# Specs

One summary per shipped change, written by devpipe's merge-request stage; the working spec folders never leave their run worktree.

- [Transition-table orchestration](./0001-transition-table-orchestration.md) — The linear stage loop becomes a deterministic transition table over marker lines, with gates, capped feedback edges, a code validate node and --spec/--from resume.
- [Model routing and escalation](./0002-model-routing-and-escalation.md) — A tool-less Haiku router rates each task trivial, standard or deep; a (stage, tier) table in code picks models, and failed gates escalate the implement model.
- [Interactive analyst stage](./0003-interactive-analyst-stage.md) — The plan stage becomes a terminal conversation the human steers and approves; autonomous stages stay silent and halt only on gates.
- [Web researcher bench stage](./0004-web-researcher-stage.md) — A web-enabled specialist stage, off the default path, that runs only when plan or research emits a NEEDS-WEB line or when invoked by hand.
- [Per-run cost and turns log](./0005-run-log.md) — Every pipeline run appends one JSONL line to ~/.devpipe/runs.jsonl with per-stage model, cost, turns and duration plus tier, escalations and outcome.
- [Worktree isolation for pipeline runs](./0006-worktree-isolation.md) — Each run gets its own branch devpipe/NNNN-slug and a worktree under ~/.devpipe/worktrees; the checkout is never touched and the MR is the merge-back.
- [Stage system prompts as markdown files](./0007-prompts-as-files.md) — Stage and router system prompts move from string literals in src/stages.ts to prompts/<stage>.md, loaded relative to the devpipe install.
- [Forge-agnostic issue intake and merge requests](./0008-forge-agnostic-integration.md) — --issue pulls a GitHub, GitLab or Bitbucket issue into the run by deterministic code, and the merge-request stage drops the GitLab MCP for the forge CLI ladder.
- [Eval harness](./0009-eval-harness.md) — devpipe eval runs fixed tasks against disposable fixture repos, scores outcome, verdict and check commands, and appends results tagged with the devpipe commit.
- [Solution stage](./0010-solution-stage.md) — A stage between research and implement generates up to four archetype solutions behind a build verdict, then decides one or halts for the human to choose.
- [Standalone review entry](./0012-standalone-review.md) — devpipe review reviews an existing merge request with the pipeline's review stage, from deterministic MR and linked-issue fetches, and publishes only in a separate step.
- [Tracker write paths](./0013-tracker-write-paths.md) — A tracker abstraction separates where tickets live from where code lives; devpipe tickets breaks a doc into tickets, and --issue runs leave a note on their ticket.
- [Escalation permission gating](./0016-escalation-permission-gating.md) — Auto-escalation is capped at one rung above the run's starting model and never enters fable; further rungs halt for approval through --implement-model, and --retry-context makes declining usable.
- [Local working specs, committed summary](./0017-local-working-specs.md) — Working spec folders stay in the run worktree, untracked and versioned in their own git repo; the merge-request stage writes one committed summary, and push plus MR creation are deterministic code.
- [Stage guardrails](./0018-stage-guardrails.md) — A PreToolUse deny list and per-stage write scope in code, tools-list schema restriction, turn caps, a per-run base commit and a marker-anchored verdict.
- [Run cleanup with spec-folder archive](./0019-run-cleanup.md) — devpipe cleanup archives the working spec folder of every merged run with its history, removes worktree and branch, and says why each other run was kept.
- [Spec format drift fixed at the source](./0020-stop-spec-format-drift-every-spec-writin.md) — Spec-writing stages name the spec-authoring skill, implementation notes become a bounded decision log, and a print-only format lint reports drift at the stage that caused it.
- [Deterministic eval routing and router evals](./0021-make-eval-routing-deterministic-and-test.md) — Stage evals pin their complexity tier and never call the router; router evals score the tier the router picks, so an eval failure points at one cause.
- [Router rates the ticket text on --issue runs](./0022-implement-github-ticket-25-router-rates-.md) — The complexity router judges an --issue run from the full ticket text instead of its title, and records the context level and sufficiency it judged.
- [Review priority map for the human reviewer](./0024-implement-github-ticket-44-review-writes.md) — The review stage writes four tier files and a coverage map that place each changed file by the depth of check it needs, with halts on an oversized tier 1 and a print-only completeness check.
- [TDD stage between solution and implement](./0025-implement-github-ticket-14-0011-tdd-stag.md) — Adds a tdd node that writes marked failing tests and a plan.md outline before implement; code confirms red, unmarks the tests, and validate rejects leftover markers.
- [Publish-time archive of working specs](./0026-implement-github-ticket-48-archive-worki.md) — The spec folder is archived when a merge request publishes and cleanup refreshes that archive, so removing a run worktree no longer destroys its specs.
- [Run-start failure logging and spec-less worktree cleanup](./0027-implement-github-ticket-50-run-start-fai.md) — A run that fails or is interrupted after its spec number is assigned now writes one run-log line, and cleanup names spec-less worktrees instead of calling them unpublished.
- [Observations log for devpipe friction and emergent behavior](./0028-implement-github-ticket-53-observations-.md) — Stages write friction in devpipe itself to observations.md, code files each new line into a global JSONL log, and devpipe observe adds, lists and files entries by hand.
- [Ticket context fetch for --issue runs](./0030-implement-github-ticket-27-fetch-ticket-.md) — --issue runs record ticket comments, parent, linked and child tickets, and remote link URLs in issue.md at zero model cost, so plan sees the whole ticket.
- [Ticket context summary and remote-link cap for --issue runs](./0031-implement-github-ticket-61-ticket-contex.md) — Large --issue tickets get a condensed issue-summary.md from one tool-less model call, and recorded remote links are capped at 20.
- [Forge and Tracker contracts with a recorded project forge](./0033-forge-and-tracker-contracts.md) — Every code-host and ticket call goes through one Forge or Tracker contract with a class per host, and the project's forge is detected at command start and recorded in git config.
- [TDD stage changes existing tests](./0034-tdd-changes-existing-tests.md) — The tdd stage may rewrite or delete an existing test when the requirements change what it asserts, under the same expected-failure marker and red check, and review is told which test files changed.
- [Spec document line cap raised to 160](./0035-spec-line-cap-160.md) — Working spec documents and review map files may run to 160 lines instead of 120, and the spec format version is 3.
