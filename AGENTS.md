# devpipe — project context

## What this is

A personal AI-assisted development platform built on the Claude Agent SDK (TypeScript). It runs a deterministic seven-stage pipeline — plan → research → solution → tdd → implement → review → merge-request — where each stage is an independent `query()` call with its own model, system prompt, tool allowlist, and at most one MCP server. Orchestration is plain TypeScript, not agentic delegation: the pipeline shape is fixed code, and agentic freedom exists only inside each stage.

## Core design principles (do not violate)

1. **Specs are the memory.** Stages never share transcripts. They communicate only through markdown files in `specs/NNNN-slug/` (requirements.md, research.md, solution.md, implementation-notes.md, review.md). Those working specs live in the run worktree beside the change, never tracked by the project (`.git/info/exclude`), each folder its own git repo; publishing copies them to `~/.devpipe/archive/` as a draft (a worktree removed outside devpipe costs only later edits), and `devpipe cleanup` refreshes that archive and adds `cleanup.md`, the final record, before removing the worktree. What ships with the code is one summary, `specs/NNNN-slug.md`, written by the merge-request stage; the summaries form an Open Knowledge Format bundle (OKF 0.2, provenance stamped by code, `specs/index.md` reserved listing). The artifact contract: anything read by more than one stage, anything cheaper to keep outside context, and anything a later stage must not forget or twist lives in a file. Anything decided gets written down; anything written down is never re-derived in context.
2. **Minimal tool surface per stage.** Every tool schema costs tokens on every turn. A stage gets a tool or MCP server only if its job requires it. Every `query()` passes `tools: [...allowedTools, "Skill"]` — `allowedTools` only pre-approves; `tools` is what removes the other schemas (Agent included) from context. The reviewer reports, never fixes. The MR author reads spec docs, never the diff.
3. **Search escalation ladder, not search MCPs.** ripgrep → ast-grep → ctags via Bash (`.claude/skills/code-search/SKILL.md`), with the claude-context semantic-search MCP as tier 4, research stage only, opt-in via `MILVUS_ADDRESS`.
4. **Deterministic orchestration.** Pipeline flow, stage gating, sequencing, and every outward write (push, MR, tracker) live in TypeScript. Never move orchestration decisions into prompts.
5. **Portability.** Durable assets (prompts, skills, specs, search tooling) stay vendor-neutral markdown/CLI. Only the use of `query()` is Anthropic-specific, and it must stay that way — a harness swap should be a weekend job.
6. **Audit trail.** A PostToolUse hook git-commits after every Edit/Write (`agent(<stage>): checkpoint <file>`) to the repository that owns the file — spec files to the spec folder's repo (only that file), code to the run branch. Code-written spec files commit on write, so anything uncommitted at a stage boundary is a human edit: committed as `human: edit <files>` and announced in the next stage's prompt. Keep this in any refactor.

## Design direction (Kiro-era learnings, 2026-07-11)

The owner previously built this workflow as a hand-rolled multi-agent system in Kiro. Learnings that bind devpipe design:

1. **Interns model.** Stages are interns: very good in a narrow scope, they never naturally improve. All improvement flows into durable assets — stage prompts, skills, specs — and the eval harness measures whether a change reduced human nudging. Repeated corrections of a stage mean implicit knowledge belongs in a prompt or skill.
2. **Two interaction tiers.** Judgment-heavy stages (plan, solution, tdd, and the tickets entry) are conversational — nudge, adjust, approve inside the stage session. Autonomous stages halt only on tripped gates. Stopping is the default under uncertainty; being asked at every step is a failure mode too.
3. **Non-linearity is a transition table.** Guarded transitions and capped feedback edges over machine-readable markers (VERDICT:, OPEN:, NEEDS-WEB:) in code — never an agent router. Mechanical validation (tests/lint) is a code gate, not model tokens.
4. **Escalate on failure over predict up front.** A complexity router sets starting models, biased upward; failed gates deterministically escalate the model on retry. Underestimation costs more than overpayment.
5. **Bench specialists.** Rare-use stage definitions (web-research first) invoked by gate markers or `--stages`, never always-on.

## File map

One line per file: what it owns. Behavior detail lives in the code and in the spec summaries (`specs/index.md`).

- `AGENTS.md` — this file, the instruction source; `CLAUDE.md` is a one-line `@AGENTS.md` import. Target repos work the same way (`settingSources: ["project"]`)
- `src/index.ts`, `src/commandLine.ts` — CLI entry and flag parsing; subcommands `review`, `tickets`, `ticket-note`, `cleanup`, `eval`
- `src/pipeline.ts` — `runPipeline` / `runStage`: transition loop, gates, validate node, retry caps, escalation, halt and resume messages
- `src/runInterruption.ts` — SIGINT/SIGTERM during a run: listeners that write the run's one log line and exit, `RunInterruptedError` for sync children killed by the signal
- `src/stages.ts` — stage definitions: tools, MCP config, write scope, turn caps, prompt builders, output artifact
- `src/router.ts`, `src/routerInput.ts` — complexity router, (stage, tier) → model table, escalation ladder; router prompt input levels and self-report parsing
- `src/tdd.ts`, `src/tddReporter.ts` — tdd's code side: test-path rule, framework detection, red check and unmark at implement's entry, leftover-marker/placeholder validate check; node:test event reporter injected via NODE_OPTIONS
- `src/interactive.ts` — conversational stage session (TTY only, headless fallback)
- `src/specFormat.ts` — the spec format's one owner: `specFormatVersion`, marker-line parsers, stamp lines, `lintSpecFolder`
- `src/specRepository.ts` — working spec folders: exclude line, per-folder repo, commit-on-write, human-edit detection, stage leftovers
- `src/hooks.ts`, `src/guardrails.ts` — checkpoint and audit hooks; PreToolUse Bash deny list and per-stage write scope
- `src/worktree.ts` — run branch + worktree under `~/.devpipe/worktrees/` (`DEVPIPE_HOME` relocates), `setupCommands`, spec numbering inputs
- `src/cleanup.ts` — `devpipe cleanup`: refresh merged runs' spec archives and add `cleanup.md`, remove worktree and local branch; exit 1 when no run worktree exists
- `src/publish.ts`, `src/knowledgeBundle.ts` — after merge-request: stamp summary frontmatter, refresh `specs/index.md`, push, create or update the MR
- `src/forge.ts`, `src/tracker.ts` — where code lives vs where tickets live; gh / glab / Bitbucket REST / Jira REST ladders
- `src/tickets.ts`, `src/review.ts` — `devpipe tickets <doc>` breakdown and `devpipe review <MR-ref>` standalone review, each with a separate `--post`
- `src/evals.ts`, `evals/` — eval harness, task definitions, fixtures, committed `evals/results.jsonl`
- `src/runLog.ts` — one JSONL line per run to `~/.devpipe/runs.jsonl` (`DEVPIPE_RUN_LOG` overrides)
- `src/terminal.ts`, `src/claudeCli.ts`, `src/stageSkills.ts`, `src/prompts.ts` — console presentation; CLI binary seam and usage-limit watcher; bundled-skill install into the run; prompt loading
- `prompts/<stage>.md` — system prompts (nine stages + router); refine behavior here, not in code
- `.claude/skills/spec-authoring`, `.claude/skills/code-search` — skills stages load inside target repos
- `skills/devpipe-handoff/SKILL.md` — user-level skill: conversation → devpipe command
- `test/*.test.mjs` — free unit suite for the deterministic layer; agent behavior belongs to the eval harness
- `specs/NNNN-slug.md`, `specs/index.md` — one committed summary per shipped spec; full requirements live in the spec's GitHub issue
- `.github/ISSUE_TEMPLATE/spec.md` — requirements template for a new spec issue

## Invariants the code enforces (keep in any refactor)

- **Gates never fail open.** Marker lines are read through bullets, numbering, blockquotes and emphasis. A stage that leaves no output artifact, or ends early with it unchanged, halts the run (implement exempt: validate is its gate). A review without a verdict halts; REQUEST_CHANGES wins when both verdicts appear; each review round starts without review.md or its map (earlier rounds kept as `review-round-N.md`, `review-tier-1-round-N.md` …). After the verdict gate and before its edge, a missing `review-tier-1.md`, 5+ tier 1 entries, or a map file over 120 lines halts for the human; the map-completeness check is print-only. `--stages` runs keep the same gates.
- **Validation is code.** `validationCommands` come from the `.devpipe.json` at the run's base commit, so a stage cannot redefine its gate. A timeout is a failure that names itself; an unparseable config is an error, never a skipped gate.
- **Write scope.** Spec-writing stages write only inside the spec folder; merge-request adds the one summary; tdd adds only plan.md there plus worktree paths with `test` or `devpipe_tdd_stub` in a name, under a `spec` folder, or ending `_spec.rb` / `.spec.<js|ts>`; implement owns the worktree and, inside the spec folder, only implementation-notes.md. `.claude/settings*.json`, `.claude/hooks`, `.devpipe.json`, `.git` are unwritable everywhere; `.claude/skills` stays writable. Whatever a non-owning stage leaves in the worktree is set aside in the spec folder and the tree restored.
- **Bash deny list.** git push, worktree removal, network clients, forge write verbs, rm outside the worktree, repository writes from non-owning stages. Shallow parsing by design — the worktree is the isolation boundary. Guardrails apply on top of the target repo's settings and never loosen them.
- **Outward writes are separate and never forced.** Push is plain, never forced; a rejected push records PUSH-SKIPPED. Posting a review, creating tickets and publishing a ticket note are second, human-mediated invocations (or explicit config/flag opt-in). Cleanup never touches the remote branch and keeps unmerged, dirty or unpushed runs; `--force` applies only to named runs.
- **Resume.** The task is recorded once as `task.md`; printed resume commands are `devpipe [flags] --spec NNNN-slug --from <node>` with no task text. Flags that must survive a halt (`--issue`, `--implement-model`) are threaded into every later resume command.
- **Numbering and format.** Spec numbers count the checkout's `specs/`, run branches and the archive — never reused. Archived runs carry the `SPEC-FORMAT:` they were written under and are never rewritten. The format lint is print-only, never a gate.
- **Skills.** Bundled skills install into each run and are excluded from commits; a skill the target repo tracks always wins.

## Stage/model/tool matrix

Models are routed per run: a tool-less Haiku call rates the task (`COMPLEXITY: trivial | standard | deep`, upward-biased), recorded as `complexity.md` in the spec folder — edit that file to override before resume. Table and ladder live in `src/router.ts`. Every stage runs at `effort: "high"`; the router keeps the model default.

| Stage | trivial | standard | deep | Tools | MCP |
|---|---|---|---|---|---|
| plan | sonnet-5-5 | sonnet-5-5 | opus-5-5 | Read, Glob, Grep, Write, Edit (spec folder) | — |
| research | sonnet-5-5 | sonnet-5-5 | sonnet-5-5 | Read, Glob, Grep, Bash, Write, Edit (spec folder) | claude-context (opt-in) |
| solution | skipped (status-quo stub) | sonnet-5-5 | opus-5-5 | Read, Glob, Grep, Write, Edit (spec folder) | — |
| tdd | skipped | opus-5-5 | opus-5-5 | Read, Glob, Grep, Bash, Write, Edit (plan.md + test-shaped worktree paths) | — |
| implement | sonnet-5-5 | opus-5-5 | opus-5-5 | Read, Glob, Grep, Edit, Write, Bash (worktree) | — |
| review | sonnet-5-5 | opus-5-5 | opus-5-5 | Read, Glob, Grep, Bash, Write, Edit (spec folder) | — |
| merge-request | haiku-5-5 | haiku-5-5 | haiku-5-5 | Read, Write, Edit (spec folder + summary) | — |
| web-research (bench) | sonnet-5-5 | sonnet-5-5 | sonnet-5-5 | WebSearch, WebFetch, Read, Write, Edit (spec folder) | — |
| tickets (entry) | sonnet-5-5 | sonnet-5-5 | opus-5-5 | Read, Glob, Grep, Write, Edit (document folder) | — |

- **Escalation.** Failed gates escalate the implement model one rung (haiku → sonnet → opus → fable), monotonic within a run. Auto-escalation is capped at one rung above the run's starting model and never enters fable on its own (fable-5-2 is escalation-only, never in the table). Crossing either limit first spends the run's one same-model retry; the next failure halts, and the printed resume command's `--implement-model <model>` is the approval (also a manual override). `--retry-context <spec-file>` feeds the failure report to a resumed implement. Validation retries and review iterations are each capped at 2.
- **web-research** runs only when plan or research emits `NEEDS-WEB: <question>` (one re-entry per emitting stage per run) or via `--stages web-research`.
- **solution** writes a build verdict, then up to four archetypes (quick-and-dirty / robust / cheap-and-efficient / status-quo, defined in prompts/solution.md), and ends with `DECIDED: solution <slug-or-hybrid>` or halts on a divergence `OPEN:`. Trivial-tier runs skip it: code writes a status-quo stub. No NEEDS-WEB edge.
- **tdd** writes tests under each framework's expected-failure marker (node:test, jest-circus, vitest, RSpec) and plan.md; code confirms them red and strips the markers at implement's entry; validate also fails on a tdd marker or placeholder left. Its checkpoint commits are its file record.
- **validate**, between implement and review, is plain code, not a stage.
- **Target repos** must provide `.claude/settings.json` allowlisting Bash/Read/Edit/Write/Glob/Grep — `permissionMode: "acceptEdits"` covers edits only, and headless Bash denials degrade implement.

## Currently unverified (as of 2026-11-29)

Only what is still open. The dated verification history lives on each spec's issue and in the summaries' Untested sections; history with no spec is on #36, the 2026-11-14 gate work on PR #3.

- GitLab, Bitbucket and Jira paths everywhere (issue fetch, MR create and state lookup, review post, tracker writes, Jira transitions): code-complete, never run — no credentials.
- claude-context MCP env var names for the Ollama embedding provider.
- `devpipe review --post --formal` (GitHub forbids formal reviews on your own PR); cross-fork PR fetch.
- Interactive sessions in a real terminal: the document-following prompt (reply / numbered OPEN: lines with file:line and the wrapped-sentence hint / approve) and an interactive solution session.
- Escalation: declining with `--retry-context` and retry-cap exhaustion.
- Halts never fired live: plan usage limit, turn cap, stage-ended-early, validation timeout.
- All of PR #3 beyond the unit suite: gates on `--stages` runs, review-round retirement, base-commit validation config, `task.md` resume, non-owning shell refusals, stage leftovers set aside, `tokenUsage` in a live run-log line.
- Configured `publishOnMergeRequest` (only the flag override exercised).
- Publish-time archive (0026): never taken live, nor a `--delete-branch` worktree loss recovered from it; the `--stages` merge-request wiring and the end-of-run message in a full run are unit-untested.
- Router level 2 input (ticket text on `--issue` runs, forced re-rating from issue.md) and the router self-report (CONTEXT-LEVEL / CONTEXT-SUFFICIENCY, complexity.md and run-log `routing`): unit-tested only beyond the router evals (`router-ticket-title-understates` passes live, over by one).
- Review map (0024): the two evals (`review-map-tiers-weak-test`, `merge-request-names-review-areas`) never shown failing on the old prompts; AC8 halts, the stage-end map check and standalone map/note/`--post` body unit-tested only.
- TDD stage (0025): `tdd-writes-marked-failing-tests` never shown failing without the stage; the implement and review tdd prompt additions have no eval; the interactive tdd session and its halts (AC2c, AC7a, AC7b, red check) never fired live. The red check and unmark ran live only against node:test on Node 26.12 under `npm test` (the leftover check and subtest ordering are unit-tested only); jest, vitest and RSpec never run (the RSpec JSON path is unit-tested with a fake runner) — SPEC_OPTS adding vs replacing formats, `pending_message` values for marked and skipped examples (read from RSpec's source), jest-circus judged by dependencies, vitest `import()` of a missing file failing inside the test.
- Run-start logging and interrupts (0027): SIGINT/SIGTERM in a real stage session and at an interactive prompt (readline forwarding), an interrupted node keeping its finished stage entries, Ctrl+C during a real push, MR or ticket note, a forced spec-less cleanup — unit-tested only, with a fake stage CLI, fake setup commands and fake `git`/`gh`.
- `runPipeline`'s eval tier-pin forwarding has no unit test (seen working live). The plan.md rule behind halt-on-divergent-solutions has one passing sample.

Known costs, accepted: Haiku rewrites the summary 2–3 times per merge-request stage, each a checkpoint commit; a heredoc or quoted text containing a denied command name is refused; a large untracked build output left by a non-owning stage is moved into the spec folder. On subscription auth `total_cost_usd` is API-equivalent — run-log and eval costs are a proxy, not spend.

## Roadmap

Planned and shipped work lives on GitHub: the [devpipe roadmap](https://github.com/users/StaffOfHades/projects/1) Project orders it. Every spec is an issue titled `NNNN: <title>` with the `spec` label — shipped ones closed, holding the full requirements; each committed summary names its issue in `sources:`. New work starts as an unnumbered issue and runs with `devpipe --issue <n>`; the run assigns its NNNN. The issue is a reference attached to the run, never the spec number.

Second arc (agreed 2026-07-15): grow devpipe from one coding pipeline into the owner's full staff-engineer workbench — docs, tickets, spikes, fulfillment, reviews — as paths over a shared stage pool. Workflow selection stays a human word on the CLI (never an agent router); within a workflow, halts happen only at genuine decision gates.

Deferred by choice (2026-10-29): OpenTelemetry GenAI conventions for the run log (one JSONL file, one reader); MADR until the ADR skill (0014, #17) lands.

## Working in this repo (for agents)

devpipe runs on itself like on any target: a worktree under `~/.devpipe/worktrees/`, `npm ci` on creation, `npm test` as the validate gate (`.devpipe.json`), stage tools allowed by `.claude/settings.json`. The installed `dist/` keeps running from the global install, so a run never edits its own running code; changes land as an MR the owner merges.

- `npm test` builds then runs the unit suite; it is free and must stay green. `devpipe eval` costs money (about $3.40 for the nine stage tasks, 2026-11-29; the seven router tasks add under a cent) and is the owner's call.
- A change to `prompts/` or `.claude/skills/` is a behavior change: add or extend a regression eval in `evals/tasks/` that would have failed before it, and say so in implementation-notes.md. Never edit `evals/results.jsonl` by hand — the harness appends to it.
- Every stage runs at `effort: "high"`; prompt wording tuned at another effort does not transfer.
- Deterministic gates stay in TypeScript (principle 4). Do not move a gate, cap, or transition into a prompt to make a test pass.
- Marker lines (`DECIDED:`, `OPEN:`, `VERDICT:`, `NEEDS-WEB:`, `BASE-COMMIT:`, `SPEC-FORMAT:`) are parsed by `src/specFormat.ts`; changing their shape, or a mechanical rule in the spec-authoring skill (line cap, no code blocks, marker placement), means changing the parser, its tests, and bumping `specFormatVersion` together.
- Record what you verified live versus by unit test in the run's summary (Verification and Untested sections), dated. In "Currently unverified", add a line for anything new that is untested live and delete a line once it is verified. Elsewhere in this file, correct a fact your change made wrong and add nothing else. Never grow a history here — it is loaded into every session and every stage.
- A change that adds, removes or renames a stage, flag, subcommand or `src/` file updates the file map, the stage/model/tool matrix, `README.md` and `skills/devpipe-handoff/SKILL.md` in the same run.

## Owner preferences

- TypeScript/Node expert; long descriptive identifier names; minimal dependencies.
- Comments: naming and types do the explaining — never comment what code already says. Depth comments that explain a complex check, a subtle algorithm, or a non-obvious why are wanted; restating comments are lazy noise.
- Terse, decision-dense docs (see spec-authoring skill — it applies to project docs too).
- Token efficiency is a first-class requirement, not an optimization.
