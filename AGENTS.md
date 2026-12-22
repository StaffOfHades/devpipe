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

One line per file or source folder: what it owns. Behavior detail lives in the code and in the spec summaries (`specs/index.md`).

- `AGENTS.md` — this file, the instruction source; `CLAUDE.md` is a one-line `@AGENTS.md` import. Target repos work the same way (`settingSources: ["project"]`)
- `src/index.ts`, `src/commandLine.ts` — CLI entry and flag parsing (the parser imports no source file); subcommands `review`, `tickets`, `ticket-note`, `cleanup`, `observe`, `eval`
- `src/platform/` — `git.ts`: git runner for local reads and commits (stderr captured), trimmed and raw output; `worktree.ts`: run branch + worktree under `~/.devpipe/worktrees/` (`DEVPIPE_HOME` relocates), `setupCommands`, spec numbering inputs; `runInterruption.ts`: SIGINT/SIGTERM during a run — listeners that write the run's one log line and exit, `RunInterruptedError` for sync children killed by the signal; `terminal.ts`: console presentation; `prompts.ts`: prompt loading
- `src/specification/` — the spec format's one owner, in five files: `specFormat.ts` (`specFormatVersion`, line cap, stamp lines), `specFileNames.ts`, `specMarkers.ts` (marker-line parsers, verdict), `specLint.ts` (`lintSpecFolder`), `reviewMap.ts` (map entries, findings, halt condition); `specRepository.ts`: working spec folders — exclude line, per-folder repo, read, commit-on-write, checkpoint commit subject, human-edit detection, stage leftovers; `knowledgeBundle.ts`: summary frontmatter stamp, `specs/index.md` refresh; `reviewMapReport.ts`, `specLintReport.ts`: the two print-only report lines
- `src/tdd/` — tdd's code side: `tddPaths.ts` (test-path rule), `testFrameworks.ts` (detection), `tddMarkers.ts` (expected-failure markers: count, strip), `tddRecord.ts` (file record from checkpoint commits, leftover-marker/placeholder validate check), `tddRedCheck.ts` (red check and unmark at implement's entry); `tddReporter.ts`, the node:test event reporter injected via NODE_OPTIONS
- `src/forge/` — `forge.ts`: the `Forge` contract (issues, merge requests, reviews) every code-host call goes through, and the project's forge — detected at the start of every run and forge-speaking subcommand, recorded as `devpipe.forge` in the repository's git config, read from there after; one class per forge (gh / glab / Bitbucket REST) plus the shared command runner
- `src/tracker/` — `tracker.ts`: the `Tracker` contract (fetch with context, create, comment, transition, link) every ticket call goes through, tracker config, and the issue.md / issue-extras.md rendering; one class per tracker (GitHub and GitLab extend the plain forge-issue tracker Bitbucket uses, Jira REST stands alone) plus `ticketContext.ts`, the shared retried reads and the one assembly that applies the caps
- `src/agent/` — `agentSession.ts`: the one `query()` call — headless session run to its result, tool-less call (router, issue summary), token usage reading; `claudeCli.ts`: CLI binary seam and usage-limit watcher
- `src/stage/` — `stages.ts`: stage definitions (tools, MCP config, write scope, turn caps, prompt builders, output artifact, effort); `stageSession.ts`: a definition as session options, `runStage`, `StageRunResult`; `interactive.ts`: conversational session (TTY only, headless fallback); `hooks.ts`, `guardrails.ts`: checkpoint and audit hooks, PreToolUse Bash deny list and per-stage write scope; `stageSkills.ts`: bundled-skill install into the run
- `src/routing/` — `router.ts`, `routerInput.ts`: complexity router, (stage, tier) → model table, escalation ladder, router prompt input levels and self-report parsing; `tierResolution.ts`: the two routing passes — task tier, requirements tier, `complexity.md` record, approved `--route-tier`; `ticketSummary.ts`: `issue-summary.md`, one tool-less call over issue.md and issue-extras.md, run by pipeline before routing when the two exceed 10000 characters; 66% length limit
- `src/run/` — `runLog.ts`: one JSONL line per run to `~/.devpipe/runs.jsonl` (`DEVPIPE_RUN_LOG` overrides); `observations.ts`: observations log's one writer and reader — harvest of new `observations.md` lines after every stage exit but a signal (writer from checkpoint blame), `devpipe observe`, filed marks; `~/.devpipe/observations.jsonl` (`DEVPIPE_OBSERVATIONS_LOG` overrides)
- `src/pipeline/` — `runPipeline.ts`: run setup, first routing pass, run log; beside it one file per concern: `transitionTable.ts` (every transition as a plain-data row, the guard and halt-kind registries — the only caller of a gate, marker guard or tier-skip check), `transitionInterpreter.ts` (`runTransitionTable`: one interpreter for full and `--stages` runs, retry caps, escalation), `nodes.ts` (node names, edges, the loop-back table), `edgeRecord.ts` (`edges.md`: loop-back record, counts, caps, grant on resume), `gates.ts` (gate decisions), `reviewGate.ts`, `validation.ts`, `agentNode.ts` (one stage run with its checks), `runStart.ts`, `stagePrompt.ts`, `baseCommit.ts`, `tierSkip.ts`, `ticketSummaryStep.ts`, `publishStep.ts` and `publish.ts` (after merge-request: push, create or update the MR), `halt.ts` (halt kinds, halt and resume messages)
- `src/commands/` — `review.ts`, `tickets.ts`: `devpipe review <MR-ref>` and `devpipe tickets <doc>`, each with a separate `--post`, both run by `standaloneStage.ts` (one stage outside the pipeline: route, banner, run, harvest, its run log line); `cleanup.ts`: refresh merged runs' spec archives and add `cleanup.md`, remove worktree and local branch, exit 1 when no run worktree exists; `evals.ts` with `evals/`: eval harness, task definitions, fixtures, committed `evals/results.jsonl`
- Layer order, enforced by `test/repository/layers.test.mjs`: a folder imports only from itself and the folders listed above it here; a new folder has to be placed in the test. No barrel files — an import names the file that owns the symbol
- `prompts/<stage>.md` — system prompts (nine stages + router + router-requirements + issue-summary); refine behavior here, not in code
- `.claude/skills/spec-authoring`, `.claude/skills/code-search`, `.claude/skills/observations` — skills stages load inside target repos
- `skills/devpipe-handoff/SKILL.md` — user-level skill: conversation → devpipe command
- `docs/open-items.md` — what is unverified live, accepted limits and costs; read on demand, never imported
- `test/<folder>/*.test.mjs` — free unit suite for the deterministic layer, a file in the folder of the highest source layer it exercises; `test/repository/` checks the repository itself (layer order, documented caps, bundled skills, test file names, specs index, eval fixture suites, release snapshot); `test/helpers/` holds the fake CLIs and in-memory contracts, and is the only place under `test/` for a file not ending `.test.mjs` — the name guard fails on any other; agent behavior belongs to the eval harness
- `specs/NNNN-slug.md`, `specs/index.md` — one committed summary per shipped spec; full requirements live in the spec's GitHub issue
- `.github/ISSUE_TEMPLATE/spec.md` — requirements template for a new spec issue
- `scripts/release.mjs` — `npm run release`: the snapshot the global `devpipe` runs (`release/`, ignored) — compiled code, prompts, bundled skills, `release-commit`; `dist/` is the checkout's build for tests and evals
- `.githooks/post-merge` — opt-in by copy (`cp .githooks/post-merge .git/hooks/`; never `core.hooksPath`, which would run a checked-out branch's hooks): releases when a merge moves master, so the global devpipe runs merged code
- `scripts/coverage.mjs` — `npm run test:coverage`: the unit suite under Node's built-in coverage mapped to `src/`; holds the floor (fails) and warning (exit 0) levels, prints the verdict last on stderr
- `.github/workflows/test.yml` — CI: `npm test`, then `npm run test:coverage`, on every push to master and every pull request

## Invariants the code enforces (keep in any refactor)

- **Gates never fail open.** Marker lines are read through bullets, numbering, blockquotes and emphasis. A stage that leaves no output artifact, or ends early with it unchanged, halts the run (implement exempt: validate is its gate). A review without a verdict halts; REQUEST_CHANGES wins when both verdicts appear; each review round starts without review.md or its map (earlier rounds kept as `review-round-N.md`, `review-tier-1-round-N.md` …). After the verdict gate and before its edge, a missing `review-tier-1.md`, 5+ tier 1 entries, or a map file over 160 lines halts for the human; the map-completeness check is print-only. `--stages` runs keep the same gates.
- **Validation is code.** `validationCommands` and `maximumLoopBacksPerRun` come from the `.devpipe.json` at the run's base commit, so a stage cannot redefine its gate or raise its cap; an invalid run cap halts. A timeout is a failure that names itself; an unparseable config is an error, never a skipped gate.
- **Write scope.** Spec-writing stages write only inside the spec folder; merge-request adds the one summary; tdd adds only plan.md and observations.md there plus worktree paths with `test` or `devpipe_tdd_stub` in a name, under a `spec` folder, or ending `_spec.rb` / `.spec.<js|ts>`; implement owns the worktree and, inside the spec folder, only implementation-notes.md and observations.md (exact paths at the folder's top). `.claude/settings*.json`, `.claude/hooks`, `.devpipe.json`, `.git` are unwritable everywhere; `.claude/skills` stays writable. Whatever a non-owning stage leaves in the worktree is set aside in the spec folder and the tree restored.
- **Bash deny list.** git push, worktree removal, network clients, forge write verbs, rm outside the worktree, repository writes from non-owning stages. Shallow parsing by design — the worktree is the isolation boundary. Guardrails apply on top of the target repo's settings and never loosen them.
- **Outward writes are separate and never forced.** Push is plain, never forced; a rejected push records PUSH-SKIPPED. Posting a review, creating tickets and publishing a ticket note are second, human-mediated invocations (or explicit config/flag opt-in). Cleanup never touches the remote branch and keeps unmerged, dirty or unpushed runs; `--force` applies only to named runs.
- **Resume.** The task is recorded once as `task.md`; printed resume commands are `devpipe [flags] --spec NNNN-slug --from <node>` with no task text. Flags that must survive a halt (`--issue`, `--implement-model`) are threaded into every later resume command. Loop-back counts live in the spec folder's code-written `edges.md` and hold across resumes (a hand edit binds); the first resume after a cap halt records one grant.
- **Numbering and format.** Spec numbers count the checkout's `specs/`, run branches and the archive — never reused. Archived runs carry the `SPEC-FORMAT:` they were written under and are never rewritten. The format lint is print-only, never a gate.
- **Skills.** Bundled skills install into each run and are excluded from commits; a skill the target repo tracks always wins.

## Stage/model/tool matrix

Models are routed per run, twice: a tool-less Haiku call rates the task (`COMPLEXITY: trivial | standard | deep`, upward-biased) and sets plan's model; once plan's gate passes, a second call rates requirements.md beside the first tier and sets every later node. One rung applies silently; two rungs halt before research for `--route-tier`; a failed second answer halts, no fallback. Both ratings are recorded in `complexity.md`, line 1 the tier in force — a hand edit binds, deleting it re-rates both. Table and ladder live in `src/routing/router.ts`. Every stage runs at `effort: "high"`; the router and the issue summary keep the model default. The summary runs before the router reads it, so its model is fixed, never routed.

| Stage | trivial | standard | deep | Tools | MCP |
|---|---|---|---|---|---|
| plan | sonnet-5-5 | sonnet-5-5 | opus-5-5 | Read, Glob, Grep, Write, Edit (spec folder) | — |
| research | sonnet-5-5 | sonnet-5-5 | sonnet-5-5 | Read, Glob, Grep, Bash, Write, Edit (spec folder) | claude-context (opt-in) |
| solution | skipped (status-quo stub) | sonnet-5-5 | opus-5-5 | Read, Glob, Grep, Write, Edit (spec folder) | — |
| tdd | skipped | opus-5-5 | opus-5-5 | Read, Glob, Grep, Bash, Write, Edit (plan.md, observations.md + test-shaped worktree paths) | — |
| implement | sonnet-5-5 | opus-5-5 | opus-5-5 | Read, Glob, Grep, Edit, Write, Bash (worktree) | — |
| review | sonnet-5-5 | opus-5-5 | opus-5-5 | Read, Glob, Grep, Bash, Write, Edit (spec folder) | — |
| merge-request | haiku-5-5 | haiku-5-5 | haiku-5-5 | Read, Write, Edit (spec folder + summary) | — |
| web-research (bench) | sonnet-5-5 | sonnet-5-5 | sonnet-5-5 | WebSearch, WebFetch, Read, Write, Edit (spec folder) | — |
| tickets (entry) | sonnet-5-5 | sonnet-5-5 | opus-5-5 | Read, Glob, Grep, Write, Edit (document folder) | — |
| issue-summary (code step, `--issue`) | sonnet-5-5 | sonnet-5-5 | sonnet-5-5 | none — code writes its text | — |

- **Escalation.** Failed gates escalate the implement model one rung (haiku → sonnet → opus → fable), monotonic within a run. Auto-escalation is capped at one rung above the run's starting model and never enters fable on its own (fable-5-2 is escalation-only, never in the table). Crossing either limit first spends the run's one same-model retry; the next failure halts, and the printed resume command's `--implement-model <model>` is the approval (also a manual override). `--retry-context <spec-file>` feeds the failure report to a resumed implement. Validation retries and review iterations are each capped at 2. Loop-backs are rows of one table (`nodes.ts`) with soft caps counted from `edges.md`, and a run takes at most 5 loop-backs per run (`maximumLoopBacksPerRun` overrides); a validation failure unchanged since the previous attempt, over a worktree the retry left unchanged, halts as a stall. Implement escalation keeps its own ladder and never reads `edges.md`.
- **web-research** runs only when plan or research emits `NEEDS-WEB: <question>` or via `--stages web-research`. NEEDS-WEB rounds are capped at 1 per emitting stage; at the cap the run halts with the unresolved lines.
- **solution** writes a build verdict, then up to four archetypes (quick-and-dirty / robust / cheap-and-efficient / status-quo, defined in prompts/solution.md), and ends with `DECIDED: solution <slug-or-hybrid>` or halts on a divergence `OPEN:`. Trivial-tier runs skip it: code writes a status-quo stub. No NEEDS-WEB edge.
- **tdd** writes tests — new ones, and existing ones rewritten where the requirements change what they assert (review is told which files) — under each framework's expected-failure marker (node:test, jest-circus, vitest, RSpec) and plan.md; code confirms them red and strips the markers at implement's entry; validate also fails on a tdd marker or placeholder left. Its checkpoint commits are its file record.
- **validate**, between implement and review, is plain code, not a stage.
- **Target repos** must provide `.claude/settings.json` allowlisting Bash/Read/Edit/Write/Glob/Grep — `permissionMode: "acceptEdits"` covers edits only, and headless Bash denials degrade implement.

## Open items

Unverified-live items, accepted limits and costs live in `docs/open-items.md`, grouped by area — read the section for the area you are changing.

## Roadmap

Planned and shipped work lives on GitHub: the [devpipe roadmap](https://github.com/users/StaffOfHades/projects/1) Project orders it. Every spec is an issue titled `NNNN: <title>` with the `spec` label — shipped ones closed, holding the full requirements; each committed summary names its issue in `sources:` (a hand-made change names its pull request instead, or the file it changed when it landed without one). New work starts as an unnumbered issue and runs with `devpipe --issue <n>`; the run assigns its NNNN. The issue is a reference attached to the run, never the spec number.

Second arc (agreed 2026-07-15): grow devpipe from one coding pipeline into the owner's full staff-engineer workbench — docs, tickets, spikes, fulfillment, reviews — as paths over a shared stage pool. Workflow selection stays a human word on the CLI (never an agent router); within a workflow, halts happen only at genuine decision gates.

Deferred by choice (2026-10-29): OpenTelemetry GenAI conventions for the run log (one JSONL file, one reader); MADR until the ADR skill (0014, #17) lands.

## Working in this repo (for agents)

devpipe runs on itself like on any target: a worktree under `~/.devpipe/worktrees/`, `npm ci` on creation, `npm test` as the validate gate (`.devpipe.json`), stage tools allowed by `.claude/settings.json`. The global install runs the `release/` snapshot in the owner's checkout, which only `npm run release` rewrites, so a run never edits its own running code; changes land as an MR the owner merges.

- `npm test` builds then runs the unit suite; it is free and must stay green. `npm run test:coverage` runs it again under coverage and fails below the floor in `scripts/coverage.mjs`. `devpipe eval` (from a checkout: `npm run pipeline -- eval`) costs money (about $3.40 for nine of the eleven stage tasks, 2026-11-29; the router tasks add under a cent) and is the owner's call.
- A change to `prompts/` or `.claude/skills/` is a behavior change: add or extend a regression eval in `evals/tasks/` that would have failed before it, and say so in implementation-notes.md. Never edit `evals/results.jsonl` by hand — the harness appends to it.
- Every stage runs at `effort: "high"`; prompt wording tuned at another effort does not transfer.
- Deterministic gates stay in TypeScript (principle 4). Do not move a gate, cap, or transition into a prompt to make a test pass.
- Marker lines (`DECIDED:`, `OPEN:`, `VERDICT:`, `NEEDS-WEB:`, `BASE-COMMIT:`, `SPEC-FORMAT:`) are parsed by `src/specification/specMarkers.ts`; changing their shape, or a mechanical rule in the spec-authoring skill (line cap, no code blocks, marker placement), means changing the parser, its tests, and bumping `specFormatVersion` (`specFormat.ts`) together.
- Record what you verified live versus by unit test in the run's summary (Verification and Untested sections), dated. In `docs/open-items.md`, add an item for anything new that is untested live or accepted as a limit, and delete one once it is verified or fixed. Elsewhere in this file, correct a fact your change made wrong and add nothing else. Never grow a history here — it is loaded into every session and every stage.
- A change that adds, removes or renames a stage, flag, subcommand or `src/` file updates the file map, the stage/model/tool matrix, `README.md` and `skills/devpipe-handoff/SKILL.md` in the same run.

## Owner preferences

- TypeScript/Node expert; long descriptive identifier names; minimal dependencies.
- Comments: naming and types do the explaining — never comment what code already says. Depth comments that explain a complex check, a subtle algorithm, or a non-obvious why are wanted; restating comments are lazy noise.
- Terse, decision-dense docs (see spec-authoring skill — it applies to project docs too).
- Token efficiency is a first-class requirement, not an optimization.
