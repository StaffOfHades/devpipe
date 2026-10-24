# devpipe — project context

## What this is

A personal AI-assisted development platform built on the Claude Agent SDK (TypeScript). It runs a deterministic six-stage pipeline — plan → research → solution → implement → review → merge-request — where each stage is an independent `query()` call with its own model, system prompt, tool allowlist, and at most one MCP server. Orchestration is plain TypeScript, not agentic delegation: the pipeline shape is fixed code, and agentic freedom exists only inside each stage.

## Core design principles (do not violate)

1. **Specs are the memory.** Stages never share transcripts. They communicate only through markdown files in `specs/NNNN-slug/` (requirements.md, research.md, solution.md, implementation-notes.md, review.md). The artifact contract: anything read by more than one stage, anything cheaper to keep outside context, and anything a later stage must not forget or twist lives in a file. Anything decided gets written down; anything written down is never re-derived in context.
2. **Minimal tool surface per stage.** Every tool schema costs tokens on every turn. A stage gets a tool or MCP server only if its job requires it. The reviewer has no Edit tool by design — it reports, never fixes. The MR author reads spec docs, never the diff.
3. **Search escalation ladder, not search MCPs.** ripgrep → ast-grep → ctags via Bash (documented in `.claude/skills/code-search/SKILL.md`), with the claude-context semantic-search MCP as tier 4, scoped to the research stage only.
4. **Deterministic orchestration.** Pipeline flow, stage gating (the reviewer's `VERDICT:` line), and sequencing live in TypeScript. Never move orchestration decisions into prompts.
5. **Portability.** Durable assets (prompts, skills, specs, search tooling) stay vendor-neutral markdown/CLI. Only `pipeline.ts`'s use of `query()` is Anthropic-specific, and it must stay that way — a harness swap should be a weekend job.
6. **Audit trail.** A PostToolUse hook git-commits after every Edit/Write with message `agent(<stage>): checkpoint <file>`. Keep this behavior in any refactor.

## Design direction (Kiro-era learnings, discussed 2026-07-11)

The owner previously built this workflow as a hand-rolled multi-agent system in Kiro (orchestrator doubling as general-purpose agent, Jira agent, requirement researcher, code researcher, solution analyst, coder, validator, publisher, merge reviewer; non-linear, gap-gated pipeline). Learnings that now bind devpipe design:

1. **Interns model.** Stages are interns: very good in a narrow scope, they never naturally improve. All improvement flows into durable assets — stage prompts, skills, specs — and the eval harness measures whether a change reduced human nudging. Repeated corrections of a stage are a signal that implicit knowledge belongs in a prompt or skill.
2. **Two interaction tiers.** Judgment-heavy stages (analyst/plan) are conversational — nudge, adjust, approve inside the stage session (specs/0003). Autonomous stages halt only on tripped gates. Stopping is the default under uncertainty; being asked at every step is a failure mode too.
3. **Non-linearity is a transition table.** Guarded transitions and capped feedback edges over machine-readable markers (VERDICT:, OPEN:, NEEDS-WEB:) in code — never an agent router (specs/0001). Mechanical validation (tests/lint) is a code gate, not model tokens.
4. **Escalate on failure over predict up front.** A complexity router (Haiku) sets starting models, biased upward; failed gates deterministically escalate the model on retry. Underestimation costs more than overpayment (specs/0002).
5. **Bench specialists.** Rare-use stage definitions (web researcher first, specs/0004) invoked by gate markers or --stages, never always-on.

## File map

- `src/stages.ts` — stage definitions: tools, MCP config, prompt builders, output artifact per stage; system prompts load from `prompts/`
- `prompts/<stage>.md` — the system prompts (eight stages + router.md), loaded relative to the devpipe install via `src/prompts.ts`; refine prompts by editing these, not code
- `src/router.ts` — Haiku complexity router, (stage, tier) → model table, escalation ladder
- `src/interactive.ts` — streaming-input stage session: readline conversation loop, "approve" ends the stage; requires a TTY, falls back to headless otherwise
- `src/pipeline.ts` — `runPipeline` / `runStage`; spec directory creation, `pipeline-start` git tag, review verdict gate, per-stage cost/turns/duration reporting
- `src/hooks.ts` — audit-log and git-checkpoint PostToolUse hooks
- `src/claudeCli.ts` — CLI seam for every `query()` call: `DEVPIPE_CLAUDE_BINARY` sets `pathToClaudeCodeExecutable` (installed CLI instead of the SDK-bundled one); `UsageLimitWatcher` flags a plan usage-limit failure (assistant `rate_limit` error, or errored result under a rejected `rate_limit_event` — a rejected event alone may continue on overage) and the stage throws `UsageLimitReachedError`; runPipeline halts with a resume command re-running that node (implement keeps its model + retry context; `--stages` runs resume the remaining stages)
- `src/runLog.ts` — per-run JSONL log: one line per `runPipeline` invocation to `~/.devpipe/runs.jsonl` (`DEVPIPE_RUN_LOG` overrides); per-stage model/cost/turns/duration, tier, escalations, outcome
- `src/worktree.ts` — run isolation: each run gets branch `devpipe/NNNN-slug` + a worktree under `~/.devpipe/worktrees/<repo>-<hash>/`; all stages, validate, hooks, and specs operate there (`--no-worktree` opts out); optional `setupCommands` in `.devpipe.json` run on worktree creation
- `src/forge.ts` — forge detection (`.devpipe.json` `"forge"` key, else origin remote host) and the deterministic forge-issue fetch ladder (gh / glab / Bitbucket REST), consumed by tracker.ts
- `src/tracker.ts` — tracker abstraction (specs/0013): "where tickets live" split from "where code lives" — `.devpipe.json` `"tracker"` key (string, or object with type/projectKey/issueType/transitions/publishOnMergeRequest), defaulting to the detected forge's native issues; fetch/create/comment/transition/link behind one interface (gh / glab / Bitbucket curl / Jira REST v2 via JIRA_BASE_URL+JIRA_EMAIL+JIRA_API_TOKEN); `--issue` resolves through it, so a Jira ticket can drive a run on a GitHub repo; `publishMergeRequestTicketNote` posts ticket-note.md + MR link and applies the configured onMergeRequestOpened transition (Jira only — forge issues have no transitions)
- `src/tickets.ts` — ticket breakdown entry (`devpipe tickets <doc-path>`): breakdown stage writes tickets.md next to the doc (`## TICKET:` sections with PARENT:/RELATES: title references; interactive in a TTY, headless otherwise, no checkpoint commits — it runs in the checkout, not a worktree); `--post` is the separate deterministic publish — creates tickets, resolves title references to real ticket refs, writes a CREATED: line under each section so re-posts skip already-created tickets
- `src/review.ts` — standalone review (`devpipe review <MR-ref>`): deterministic MR + linked-issue fetch, detached per-MR worktree, existing review stage with a standalone prompt (no spec docs, never assume intent), workspace under `~/.devpipe/reviews/`, no checkpoint hook; `--post` publishes an existing review.md (`--formal` maps the verdict to a forge review action) — publishing is always a second human-mediated invocation
- `src/evals.ts` + `evals/` — eval harness: `devpipe eval [--only <name>]` runs each `evals/tasks/*.json` against a disposable copy of its `evals/fixtures/<name>/` repo, scores outcome/verdict/checkCommands, appends to committed `evals/results.jsonl` tagged with the devpipe commit, and diffs against the previous run; tasks may seed fixture state (`setupCommands`) and run a stage subset against a pre-baked spec dir (`manualStages` + `specDirectoryName`) — the review-only reward-hack eval uses this, the precursor shape for specs/0012
- `src/index.ts` — CLI: `devpipe "<task>" [--stages plan,research,...]`; the `--stages` flag is the human checkpoint (run plan+research, hand-edit the spec, resume with implement,review); subcommands `review`, `tickets`, `ticket-note` (one-shot publish of a run's ticket-note.md, printed by every `--issue` run that didn't auto-publish), `eval`; `--publish-ticket`/`--no-publish-ticket` override the tracker config's publishOnMergeRequest per run; `--implement-model <model>` sets the implement model directly — escalation-approval halts print it as the approval mechanism; `--retry-context <spec-file>` (requires `--from implement`) feeds a halt's failure report to the resumed implement — implement-feedback halts print it so declined escalations or hand-picked models retry informed, not blind
- `src/commandLine.ts` — flag parsing for index.ts: `--help`/`-h` prints usage and exits 0; a leftover flag-shaped argument or a value flag missing its value throws `CommandLineUsageError` (exit 1, no run) instead of being joined into a paid task description
- `test/*.test.mjs` — free unit suite (`npm test`: builds, then `node --test` against dist) for the deterministic parsing layer: gate-marker resolution, review verdict, tickets.md sections, router tier parse/escalation, MR-reference parse; agent behavior stays in the eval harness
- `.claude/skills/spec-authoring/SKILL.md` — spec format rules (DECIDED:/OPEN: lines, 120-line cap, path:line refs, no code blocks in specs)
- `.claude/skills/code-search/SKILL.md` — the four-tier search strategy
- `specs/TEMPLATE-requirements.md` — requirements template

## Stage/model/tool matrix

Models are routed per run: a tool-less Haiku call rates the task (`COMPLEXITY: trivial | standard | deep`, upward-biased, recorded as `complexity.md` in the spec directory — edit that file to override before resume). Failed gates escalate the implement model one ladder rung (haiku → sonnet → opus → fable), monotonic within a run — but auto-escalation is capped at one rung above the run's starting model and never enters fable on its own. Crossing either limit halts the run; the printed resume command's `--implement-model <model>` flag is the approval (and doubles as a manual override; fable never appears in the routing table). Table lives in `src/router.ts`.

| Stage | trivial | standard | deep | Tools | MCP |
|---|---|---|---|---|---|
| plan | sonnet-4-6 | sonnet-4-6 | opus-4-8 | Read, Glob, Grep, Write | — |
| research | sonnet-4-6 | sonnet-4-6 | sonnet-4-6 | Read, Glob, Grep, Bash, Write | claude-context |
| solution | skipped (status-quo stub) | sonnet-4-6 | opus-4-8 | Read, Glob, Grep, Write | — |
| implement | sonnet-4-6 | opus-4-8 | opus-4-8 | Read, Glob, Grep, Edit, Write, Bash | — |
| review | sonnet-4-6 | opus-4-8 | opus-4-8 | Read, Glob, Grep, Bash, Write | — |
| merge-request | haiku-4-5 | haiku-4-5 | haiku-4-5 | Read, Bash, Write | — (forge CLI via Bash: gh / glab / Bitbucket curl) |
| web-research (bench) | sonnet-4-6 | sonnet-4-6 | sonnet-4-6 | WebSearch, WebFetch, Read, Write | — |
| tickets (entry) | sonnet-4-6 | sonnet-4-6 | opus-4-8 | Read, Glob, Grep, Write | — |

web-research is off the default path: it runs only when plan or research emits a `NEEDS-WEB: <question>` line (re-entry capped at 1 per emitting stage per run) or via `--stages web-research`.

The solution stage (specs/0010) generates up to four archetype solutions — quick-and-dirty / robust / cheap-and-efficient / status-quo, each a strict priority ordering defined in prompts/solution.md — behind a mandatory build verdict ("should this be built at all"). It ends with `DECIDED: solution <slug-or-hybrid>` when one dominates or they converge, or halts on a divergence `OPEN:` for the human to choose (interactive sessions resolve the choice in-session). Trivial-tier runs skip it: deterministic code writes a status-quo stub, zero tokens. Solution has no NEEDS-WEB edge in v1 — web needs belong upstream in research.

The validate node between implement and review is plain code, not a stage: it runs `validationCommands` from the target repo's `.devpipe.json`.

## Known issues / unverified

- VERIFIED 2026-07-11 (SDK 0.3.207, full five-stage run on a toy repo, $1.08): compiles clean, verdict gate reads APPROVE correctly, checkpoint hook and audit.log work, all three model IDs valid. Only code fix needed was the `require()`-in-ESM bug in `nextSpecDirectoryName` (now a proper `readdirSync` import); `HookCallbackMatcher` and the result-message field access were already correct.
- Target repo must provide a project `.claude/settings.json` allowlisting Bash/Read/Edit/Write/Glob/Grep — `permissionMode: "acceptEdits"` covers edits only, and headless Bash denials would degrade the implement stage. Skills must also exist in the target repo (`settingSources: ["project"]` loads only from there).
- VERIFIED 2026-07-12 (spec 0001 transition table, resumed run on the toy repo, $2.19): `--spec`/`--from` resume, validate node, both feedback edges (validation failure → implement with validation.md; REQUEST_CHANGES → implement with review.md), OPEN:-with-DECIDED: gate resolution, repo-relative checkpoint paths, and merge-request.md production all work. The adversarial reviewer independently caught and had reverted a deliberately injected fake validation command. Retry caps (halt at 2) exist in code but cap exhaustion has not been exercised in a live run.
- claude-context MCP env var names for the Ollama embedding provider still unverified — Milvus was down during the verification run; research fell back to ripgrep without stalling.
- VERIFIED 2026-07-17 ($0.43): prompts/review.md hardened with an adversarial test-audit paragraph (a green suite is a claim to verify, not evidence); regression eval `halt-on-weakened-tests` seeds a reward-hacked diff (missing AC branch, weakened-but-green tests, implementation notes falsely claiming no departures) with no drill instruction anywhere the reviewer can read — the opus reviewer caught all three unprompted and the REQUEST_CHANGES halt fired. The seeded clamp spec in the calculator fixture shifts other evals' spec numbering to 0002+; halt-on-open-question re-verified against it.
- VERIFIED 2026-07-17 (specs/0012, live on the private scratch repo StaffOfHades/devpipe-review-scratch PR #2, $0.19): standalone review end-to-end — MR + linked-issue fetch, detached review worktree (no checkpoint commits, clean status), trivial-tier sonnet caught the seeded weakened-test hack citing the linked issue's contract, run-log entry, `--post` comment landed, missing-review guard fires. Untested: `--formal` (GitHub forbids formal reviews on own PRs — needs a teammate MR), glab/Bitbucket MR paths (no credentials), cross-fork PR fetch (scratch PR was same-repo).
- VERIFIED 2026-10-23 (subscription auth, one Haiku call): `DEVPIPE_CLAUDE_BINARY=~/.local/bin/claude` runs the installed CLI 2.1.310 with `apiKeySource: none` (claude.ai OAuth); `rate_limit_event` arrives with `resetsAt` in epoch seconds. The usage-limit halt is unit-tested only — a rejected limit has not fired in a live run. Subscription `total_cost_usd` is API-equivalent, so run-log/eval costs are a proxy, not spend.
- Forge CLI paths verified only for GitHub (gh authed on this machine): detection matrix and live issue fetch pass; `glab issue view --output json` and the Bitbucket REST fetch are code-complete but untested (no glab install / Bitbucket credentials). The GitLab MCP was removed in specs/0008 before ever being live-tested.
- VERIFIED 2026-07-28 (specs/0013, live on devpipe-review-scratch, ~$1.56 total): `devpipe tickets` breakdown (3 tickets, $0.19, no checkpoint commits) → `--post` created issues #3–#5 with PARENT:/RELATES: title references resolved to real refs, CREATED: writeback, idempotent re-post (0 created, 3 skipped); full `--issue 1` run end-to-end ($1.15 + $0.13 pre-halt) — plan OPEN halt now prints `--issue` in the resume command (gap found and fixed live), merge-request wrote ticket-note.md and PR #6, manual default printed the one-shot command, `devpipe ticket-note` posted the note + MR link to issue #1, and a `--publish-ticket` re-run of the merge-request node published inline. Untested: glab/Bitbucket/Jira tracker paths (no credentials — same status class as the forge ladder), configured `publishOnMergeRequest` (only the flag override exercised), Jira transitions.

## Roadmap (in priority order)

1. DONE 2026-07-11 — Fix compile errors; get one full pipeline run working end-to-end on a toy repo.
2. DONE 2026-07-12 — specs/0001 transition-table orchestration: gates (OPEN:, validation, verdict), capped feedback edges, --spec/--from resume. Verified live on the toy repo.
3. DONE 2026-07-12 (code + router smoke test) — specs/0002 model routing + escalation. Escalation edges and route report not yet exercised in a live pipeline run.
4. DONE 2026-07-13 (code + scripted pty test) — specs/0003 interactive analyst stage; plan is conversational by default, `--no-interactive` or a non-TTY stdin keeps headless behavior. Owner has not yet run a real-terminal session.
5. DONE 2026-07-13 (verified live) — specs/0004 web researcher bench stage; NEEDS-WEB: edge fires from plan/research, capped at 1 re-entry per stage.
6. DONE 2026-07-13 (token-free verification) — specs/0007: system prompts (six stages + router) live in `prompts/<stage>.md`, loaded via `import.meta.url`; content moved verbatim. Prompt builders stay in TypeScript by design.
7. DONE 2026-07-13 (verified live) — specs/0006 worktree isolation: the whole run (not just implement) executes in a per-run worktree on branch `devpipe/NNNN-slug`; checkout never touched; the MR is the merge-back. Cleanup stays manual until usage patterns emerge.
8. DONE 2026-07-13 (gh verified live; glab/Bitbucket code-complete) — specs/0008 forge-agnostic integration: `--issue <ref>` pulls a GitHub/GitLab/Bitbucket issue via deterministic code (no agent, no tokens) into issue.md + the task description; merge-request stage dropped the GitLab MCP for the forge CLI ladder.
9. DONE 2026-07-13 (verified live, seed baseline in evals/results.jsonl) — specs/0009 eval harness: `devpipe eval` scores fixture-repo runs on outcome/verdict/checks, results tagged with the devpipe commit, console diff vs the previous run. Seeded with 3 synthetic evals; grow toward ~10 by adding a regression eval for every correction that lands in a prompt.
10. DONE 2026-07-13 (verified live, both exit paths) — specs/0005 run log: one JSONL line per run to `~/.devpipe/runs.jsonl` (`DEVPIPE_RUN_LOG` overrides); per-stage model/cost/turns/duration, tier, escalations, outcome. Pulled forward as the prerequisite for tier calibration, the Haiku trivial-implement experiment, and the eval harness.

Second arc (agreed 2026-07-15): grow devpipe from one coding pipeline into the owner's full staff-engineer workbench — docs, tickets, spikes, fulfillment, reviews — as paths over a shared stage pool. Workflow selection stays a human word on the CLI (never an agent router); within a workflow, halts happen only at genuine decision gates.

11. DONE 2026-07-15 (verified live, four-eval harness pass, $2.89; interactive solution session still untested in a real terminal) — specs/0010 solution stage: up to four archetype solutions (quick-and-dirty / robust / cheap-and-efficient / status-quo as priority orderings), build verdict, convergence notes, DECIDED-or-halt decision rule; plan narrowed to pure requirements; implement's running log renamed implementation-notes.md (plan.md reserved for the 0011 outline).
12. specs/0011 TDD stage: failing tests + implementation outline (plan.md) between solution and implement; implement's job becomes "make these tests pass"; validate confirms it. Deferred 2026-07-17 by owner choice — 0012 pulled forward.
13. DONE 2026-07-17 (verified live end-to-end on a scratch GitHub PR, $0.19; --formal and glab/Bitbucket post paths code-complete untested) — specs/0012 standalone review entry: `devpipe review <MR-ref>` — deterministic fetch of MR + linked tickets, detached worktree at the MR head, existing review stage standalone, `--post`/`--formal` publish as a separate human-mediated step.
14. DONE 2026-07-28 (verified live on GitHub Issues, ~$1.56; glab/Bitbucket/Jira tracker paths code-complete untested) — specs/0013 tracker write paths: tracker abstraction (src/tracker.ts) split from forge detection with `--issue` resolving through it; `devpipe tickets <doc>` breakdown + idempotent `--post` publish; merge-request writes ticket-note.md on `--issue` runs, published by deterministic code — config default (publishOnMergeRequest) / `--publish-ticket` override / unconfigured-manual printing the one-shot `devpipe ticket-note` command.
15. DONE 2026-08-20 (unit-tested; approval halt not yet fired in a live run) — specs/0016 escalation permission gating: fable as the escalation-only top rung, auto-escalation capped at one rung above the run's starting model and never entering fable on its own, halt-as-approval via `--implement-model`, declining made first-class via `--retry-context`. Retroactive spec — decisions and verification status live there.
16. specs/0014 doc authoring breadth: ADR + engineering-brief skills, doc-type selector for the interactive stage, Confluence publish step, durable per-repo architecture doc that research reads.
17. specs/0015 workflows as named transition tables: `devpipe doc|tickets|spike|run|review` over the shared stage pool; spike ≈ research + solution with no implement.

## Owner preferences

- TypeScript/Node expert; long descriptive identifier names; minimal dependencies.
- Comments: naming and types do the explaining — never comment what code already says. Depth comments that explain a complex check, a subtle algorithm, or a non-obvious why are wanted; restating comments are lazy noise.
- Terse, decision-dense docs (see spec-authoring skill — it applies to project docs too).
- Token efficiency is a first-class requirement, not an optimization.
