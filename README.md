# devpipe — spec-driven agent pipeline on the Claude Agent SDK

A personal AI-assisted development platform. One command takes a task from
description (or tracker ticket) to an open merge request: plan → research →
solution → implement → validate → review → merge-request. Each stage is an
isolated `query()` call with its own model, system prompt, and tool
allowlist; the pipeline shape itself is plain TypeScript, never an agent's
decision.

Two ideas drive the design:

- **Specs are the memory.** Stages never share transcripts. They communicate
  only through markdown artifacts in `specs/NNNN-slug/` — working documents
  that live in the run's worktree beside the change, outside the project's
  history, in their own git repository. What ships with the code is one summary, `specs/NNNN-slug.md`.
  Anything decided is written to a file; anything in a file is never
  re-derived in context.
- **Deterministic orchestration.** Sequencing, gates, retries, model
  escalation, and every tracker/forge write are code. Agentic freedom exists
  only inside a stage.

## How a run flows

`devpipe "add rate limiting to the API" [--issue 42]`

1. **Route** — a tool-less Haiku call rates the task `trivial | standard |
   deep` (upward-biased: underestimating costs more than overpaying). The
   tier picks each stage's model from the table in `src/router.ts` and is
   recorded as `complexity.md` — edit that file before a resume to override.
2. **Isolate** — the run gets branch `devpipe/NNNN-slug` and a git worktree
   under `~/.devpipe/worktrees/`. Every stage, hook, code change, and working
   spec lives there (specs excluded via `.git/info/exclude`, never tracked);
   your checkout is never touched. Open the worktree folder to read or edit
   specs at a halt and to run the change — a branch can be checked out in only
   one worktree, so don't switch your checkout to it. Once the MR merges,
   `devpipe cleanup` archives the working specs (with their git history) to
   `~/.devpipe/archive/` and removes the worktree and branch; runs with an
   open MR, uncommitted changes or unpushed commits are kept and the reason
   printed. `--no-worktree` opts out.
3. **Plan** — writes `requirements.md`. Interactive in a TTY: the agent
   drafts, you adjust in conversation, type `approve` to end the stage.
   Unresolved `OPEN:` lines halt the run for you to answer in the file.
4. **Research** — investigates the codebase, writes `research.md` with
   file:line references. Either of plan/research may emit
   `NEEDS-WEB: <question>`, which invokes the bench web-research stage
   (capped at one re-entry per stage per run).
5. **Solution** — writes `solution.md`: a build verdict first ("should this
   be built at all"), then up to four archetype designs (quick-and-dirty /
   robust / cheap-and-efficient / status-quo). Ends with
   `DECIDED: solution <slug>` or halts on a divergence `OPEN:`. Trivial-tier
   runs skip it with a zero-token status-quo stub.
6. **Implement** — makes the change, logs decisions and departures to
   `implementation-notes.md`.
7. **Validate** — a code gate, not a stage: runs `validationCommands` from
   the target repo's `.devpipe.json`. Failure feeds the report back to
   implement and escalates its model one rung (haiku → sonnet → opus →
   fable). Auto-escalation is capped at one rung above the run's starting
   model and never enters fable on its own — beyond that the run halts and
   the printed resume command's `--implement-model` flag is the approval.
   Retries are capped at 2.
8. **Review** — adversarial by prompt: treats a green suite as a claim to
   verify, audits tests for weakened assertions, probes uncovered edges. Its
   Write/Edit reach only the spec folder (a code guardrail) — it reports,
   never fixes. Writes `review.md` ending
   in `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`; code parses the
   verdict. REQUEST_CHANGES feeds back to implement (also escalating),
   capped at 2 iterations.
9. **Merge request** — Haiku (Read/Write/Edit, spec folder and summary only) writes the feature summary
   `specs/NNNN-slug.md` into the branch and `merge-request.md` from the spec
   docs (never the diff — that is why Haiku suffices), distilling their
   decisions as design notes rather than linking them. The summary carries
   Open Knowledge Format frontmatter (`type: feature-summary`, title,
   description, tags); deterministic code then stamps its provenance
   (`generated`, `sources`), refreshes `specs/index.md` so the summaries
   form an OKF 0.2 bundle any agent can read, pushes the branch (never forced) and opens or updates the MR via the forge
   CLI, recording the outcome in `publish.md`. On `--issue` runs the stage also
   writes `ticket-note.md`, a watcher-facing summary for the source ticket.
10. **Ticket note** — deterministic code posts `ticket-note.md` + the MR
    link to the ticket, or (the unconfigured default) prints the one-shot
    `devpipe ticket-note` command for you to run after reading the note.

Every halt prints the exact resume command
(`devpipe "<task>" --spec NNNN-slug --from <node>`). Halts that feed back
to implement include `--retry-context validation.md|review.md` so the
resumed implement sees the failure report instead of retrying blind — on
any model you choose, or skip the model entirely by fixing the worktree
yourself and resuming `--from validate`. Every Edit/Write during
a run is git-committed by a hook (`agent(<stage>): checkpoint <file>`) to the
repository that owns the file — code to the run branch, specs to the spec
folder's own repository — so both are step-by-step audit trails alongside
`specs/NNNN-slug/audit.log`. Spec edits you make by hand at a halt are
committed as `human: edit <files>` when the run resumes, and the next stage is
told which files changed and shown the diff.

## Source walkthrough

| File | Role |
|---|---|
| `src/index.ts` | CLI: flag parsing, subcommand dispatch (`review`, `tickets`, `ticket-note`, `cleanup`, `eval`, default pipeline run), `--issue` ticket fetch into `issue.md` + the task description |
| `src/pipeline.ts` | The orchestrator: `runPipeline`'s transition loop over nodes, gate checks (`OPEN:`, `DECIDED:`, `VERDICT:`), the validate node, retry caps, model escalation, halt/resume messages, the ticket-note terminal node, run-log emission; `runStage` wraps one headless `query()` call |
| `src/stages.ts` | Declarative stage table: per stage the tool allowlist, MCP servers, system-prompt file, prompt builders (initial / retry / interactive), and output artifact |
| `src/router.ts` | Complexity classification (Haiku, `COMPLEXITY:` line parse), the (stage × tier) → model table, the escalation ladder |
| `src/interactive.ts` | Conversational stage session over a streaming-input `query()`: readline loop, your replies become agent turns, `approve` ends the stage; requires a TTY, falls back to headless |
| `src/specFormat.ts` | The spec format's owner: `specFormatVersion`, the marker-line parsers the gates use, the `SPEC-FORMAT:`/`DEVPIPE-COMMIT:` stamp written into `base-commit.md` at run start, and the mechanical lint cleanup runs at archive time |
| `src/worktree.ts` | Run isolation: branch + worktree creation/reuse under `~/.devpipe/worktrees/<repo>-<hash>/`, `.devpipe.json` `setupCommands` on creation, reviews root under `~/.devpipe/reviews/`, archive root under `~/.devpipe/archive/`; `DEVPIPE_HOME` moves all three |
| `src/cleanup.ts` | `devpipe cleanup`: for each run worktree, reads the MR from `publish.md`, asks the forge whether it merged, archives the spec folder (git history + `cleanup.md`) stamped with the run's spec format version and warn-only lint findings and removes worktree, branch and exclude line; keeps open, dirty, unpushed or unpublished runs with a reason; `--dry-run`, `--force` by name |
| `src/hooks.ts` | PostToolUse hooks on Edit\|Write: audit-log line + git checkpoint commit to the repository owning the file (spec folder or run branch); checkpointing is disabled for read-mostly entries (standalone review, tickets) |
| `src/specRepository.ts` | Working spec folders (specs/0017): exclude line, per-folder git repo, commit-on-write for code-written specs, human-edit detection + prompt notice, pre-0017 migration out of the worktree |
| `src/publish.ts` | After the merge-request stage: plain push of the run branch, then create-or-update the MR (gh / glab / Bitbucket REST); writes `publish.md` |
| `src/prompts.ts` | Loads `prompts/<name>.md` relative to the devpipe install, so prompts resolve from any target repo |
| `src/forge.ts` | Where *code* lives: forge detection (`.devpipe.json` `"forge"` key, else origin remote host) and the deterministic issue-fetch ladder (gh / glab / Bitbucket REST) |
| `src/tracker.ts` | Where *tickets* live, split from the forge: `.devpipe.json` `"tracker"` key defaulting to the forge's native issues; fetch/create/comment/transition/link across GitHub/GitLab/Bitbucket/Jira; `publishMergeRequestTicketNote` posts the note + MR link and applies the configured Jira transition |
| `src/tickets.ts` | `devpipe tickets <doc>`: breakdown stage writes `tickets.md` next to the doc; `--post` parses it, creates tickets, resolves `PARENT:`/`RELATES:` title references to real refs, writes `CREATED:` lines back so re-posts skip existing tickets |
| `src/review.ts` | `devpipe review <MR-ref>`: deterministic MR + linked-issue fetch, detached worktree at the MR head, the review stage run standalone (no spec docs, never assumes intent); `--post [--formal]` publishes an existing review.md as a separate invocation |
| `src/evals.ts` | `devpipe eval`: runs each `evals/tasks/*.json` against a disposable copy of its fixture repo, scores outcome/verdict/check commands, appends commit-tagged results to `evals/results.jsonl`, diffs against the previous run |
| `src/terminal.ts` | Console presentation: colored stage banners with a pipeline progress bar, a live status line (spinner/elapsed/turns/tools) and a scrolling log of the agent's tool calls while a stage runs; respects `NO_COLOR`, prints plain lines + a 60s heartbeat when piped |
| `src/claudeCli.ts` | Claude Code CLI seam shared by every `query()` call: `DEVPIPE_CLAUDE_BINARY` executable override, and the usage-limit watcher that turns a subscription limit hit into a `UsageLimitReachedError` (the pipeline halts with a resume command) |
| `src/runLog.ts` | One JSONL line per run to `~/.devpipe/runs.jsonl` (`DEVPIPE_RUN_LOG` overrides): per-stage model/cost/turns/duration, tier, escalations, outcome |
| `prompts/*.md` | The stage system prompts (plus `router.md`). Behavior tuning happens here, not in code |
| `.claude/skills/` | `spec-authoring` (artifact format rules) and `code-search` (ripgrep → ast-grep → ctags → semantic-search escalation ladder), loaded by stages from the target repo |

## Entry points

```
devpipe "<task>"  [--issue <ref>] [--stages plan,research,...] [--spec NNNN-slug]
                  [--from <node>] [--no-interactive] [--no-worktree]
                  [--publish-ticket | --no-publish-ticket] [--implement-model <model>]
                  [--retry-context <spec-file>]
devpipe review <MR-ref> [--post [--formal]]
devpipe tickets <doc-path> [--post]
devpipe ticket-note <ticket-ref> --spec <NNNN-slug>
devpipe cleanup [NNNN-slug ...] [--dry-run] [--force]
devpipe eval [--only <name>]
```

`--stages` is the human checkpoint: run `plan,research`, hand-edit the spec,
resume with `implement,review`. Generation and publication are always
separate invocations — a review is posted, tickets are created, and a ticket
note is published only by a second command (or an explicit config/flag
opt-in), never as a side effect of generating them.

## Setup

```bash
npm install && npm run build
npm test    # builds, then node --test over test/*.test.mjs — the free
            # unit suite for the deterministic parsing layer; agent
            # behavior is tested by the paid eval harness, never here
```

Auth follows the Claude Code CLI that `query()` spawns: `ANTHROPIC_API_KEY` if set (per-token billing), else the claude.ai subscription login from `claude login` (`claude setup-token` → `CLAUDE_CODE_OAUTH_TOKEN` for headless machines). On a subscription, reported costs are API-equivalent, not billed, and hitting a plan usage limit halts the run with a resume command. `DEVPIPE_CLAUDE_BINARY=~/.local/bin/claude` runs the installed CLI instead of the SDK-bundled copy — one version, one login.

Search CLIs used by the research stage (via the code-search skill):

```bash
brew install ripgrep ast-grep universal-ctags
```

Semantic search (optional; the claude-context server starts only when
`MILVUS_ADDRESS` is set, and research degrades gracefully to rg/ast-grep):

```bash
docker run -d --name milvus -p 19530:19530 milvusdb/milvus:latest standalone
ollama pull nomic-embed-text
export EMBEDDING_PROVIDER=Ollama MILVUS_ADDRESS=http://localhost:19530
```

## Target repo configuration

`.devpipe.json` at the target repo root:

```json
{
  "validationCommands": ["npm test", "npm run lint"],
  "setupCommands": ["npm install"],
  "forge": "github",
  "tracker": {
    "type": "jira",
    "projectKey": "PLAT",
    "issueType": "Task",
    "transitions": { "onMergeRequestOpened": "In Review" },
    "publishOnMergeRequest": false
  }
}
```

All keys optional: `forge` falls back to origin-host detection, `tracker`
falls back to the forge's native issues (a bare string like `"jira"` also
works), unset `publishOnMergeRequest` means manual publish. Jira needs
`JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` in the environment;
Bitbucket uses `BITBUCKET_USERNAME`/`BITBUCKET_APP_PASSWORD`.

The target repo must also provide `.claude/settings.json` allowlisting the
stage tools (Bash/Read/Edit/Write/Glob/Grep). Stages load settings and
skills from the run directory only, never from `~/.claude`; devpipe installs its
own `spec-authoring` and `code-search` skills there each run (excluded from
commits). A skill of the same name that the repo has committed takes precedence.
Project instructions are read from the repo's `AGENTS.md` (the vendor-neutral
convention) or `CLAUDE.md`; devpipe's own repo keeps `AGENTS.md` as the source
with `CLAUDE.md` importing it.

On top of the repo's settings, devpipe enforces its own guardrails in code on
every stage (specs/0018): no `git push`, no network clients or forge write
verbs, no `rm` outside the worktree, and `.claude/settings*.json`,
`.claude/hooks`, `.devpipe.json`, `.git` unwritable (skills stay editable). Each stage's Write/Edit is scoped — spec-writing stages to the
spec folder, implement to the worktree — and each headless stage has a turn
cap. A denied call returns the reason to the model; the repo's own deny rules
still apply first.

## Evals

Corrections that land in a prompt get a regression eval, so prompt changes
are measured, not vibes: `evals/tasks/*.json` pair a fixture repo with
expected outcome/verdict/checks; tasks can seed pre-baked state
(`setupCommands`) and run a stage subset (`manualStages` +
`specDirectoryName`) — the reward-hack eval seeds a buggy implementation
with weakened-but-green tests and expects the reviewer to halt the run.
Results are committed in `evals/results.jsonl`, tagged with the devpipe
commit that produced them.

## Portability posture

Everything durable is vendor-neutral: specs are markdown, prompts are
markdown, skills are SKILL.md files, search is CLI tools, forge and tracker
access is CLI/REST. The only Anthropic-specific code is the use of `query()`
in `pipeline.ts`/`interactive.ts` — glue that could be rewritten against
another harness in a weekend without touching the refined prompts, skills,
or specs.

Design rules and verification history live in `AGENTS.md`; the roadmap is the
[devpipe roadmap](https://github.com/users/StaffOfHades/projects/1) Project.
Every shipped feature has a summary in `specs/` (indexed by `specs/index.md`)
and a closed `spec` issue holding the requirements it was built from.
