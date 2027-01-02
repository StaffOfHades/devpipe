# devpipe

[![test](https://github.com/StaffOfHades/devpipe/actions/workflows/test.yml/badge.svg)](https://github.com/StaffOfHades/devpipe/actions/workflows/test.yml)

A spec-driven agent pipeline on the Claude Agent SDK. One command takes a
task or a tracker ticket to an open merge request, through seven stages with
a code gate between implement and review:

```mermaid
flowchart LR
  task([task or ticket]) --> plan --> research --> solution --> tdd --> implement --> validate{{validate}} --> review --> mr[merge-request] --> pr([open MR])
  validate -. "tests fail: retry, escalate model" .-> implement
  review -. "REQUEST_CHANGES" .-> implement
```

Each stage is an isolated `query()` call with its own model, system prompt
and tool allowlist. The pipeline shape is plain TypeScript, never an agent's
decision.

## Why it is built this way

Agent frameworks usually let a model decide what happens next and carry one
growing transcript through the whole job. Both get expensive and hard to
trust as the job grows. devpipe takes the opposite position on each:

- **Specs are the memory.** Stages never share transcripts. They communicate
  only through markdown files in `specs/NNNN-slug/`: requirements, research,
  solution, review. Anything decided is written to a file; anything in a file
  is never re-derived in context. A stage starts cold, reads what it needs,
  and a human can read or edit the same files at any halt.
- **Orchestration is code.** Sequencing, gates, retry caps, model escalation
  and every push or tracker write are TypeScript over machine-readable
  marker lines (`VERDICT:`, `OPEN:`, `DECIDED:`). Agentic freedom exists
  only inside a stage, and a gate never fails open.
- **Each stage gets the smallest tool surface its job needs.** The reviewer
  reports and cannot fix. The merge-request author reads the spec documents,
  never the diff, which is why the cheapest model can write it.
- **Stop under uncertainty.** A stage with an open question halts the run and
  prints the exact command to resume it once the question is answered in the
  file.

## It builds itself

devpipe runs on its own repository like on any other. Eleven of its merged
pull requests were produced by its own runs, among them the
[TDD stage](https://github.com/StaffOfHades/devpipe/pull/51), the
[review priority map](https://github.com/StaffOfHades/devpipe/pull/49) and the
[second routing pass](https://github.com/StaffOfHades/devpipe/pull/64). Each
shipped change leaves one summary in [`specs/`](specs/index.md): goal,
decisions, accepted costs, what was verified and what was not.

| | |
|---|---|
| Source | about 10,700 lines of TypeScript, one runtime dependency |
| Unit suite | the deterministic layer, free to run and run by CI on every pull request |
| Evals | 29 tasks for agent behavior, results committed in `evals/results.jsonl` |
| Cost of a run | $6 to $32 per merged change on this repository, halts and resumes included (API-equivalent, run log 2026-11 to 2026-12) |
| Forges and trackers | GitHub, GitLab, Bitbucket; Jira |

## Status

A personal tool, built for one person's
workflow. It is published to be read and borrowed from, not as a supported
product: there is no npm package, interfaces change without notice, and
issues and pull requests may go unanswered. What is still unverified live is
listed in [`docs/open-items.md`](docs/open-items.md).

## Quick start

Needs Node 24 or later, git, and the Claude Code CLI login or an
`ANTHROPIC_API_KEY` (see [Setup](#setup)). Opening the merge request also
needs an `origin` remote on GitHub, GitLab or Bitbucket and that forge's
login: `gh auth login`, `glab auth login`, or Bitbucket credentials.

```bash
git clone https://github.com/StaffOfHades/devpipe.git && cd devpipe
npm ci && npm run release && npm link

cd /path/to/your/repo     # needs two committed files, see below
devpipe "add rate limiting to the API"
```

The target repository needs two files, both committed — the run's worktree
is cut from HEAD: `.claude/settings.json` allowlisting the stage tools, and
`.devpipe.json` with `validationCommands` (see
[Target repo configuration](#target-repo-configuration)). Without
`validationCommands` a standard or deep run halts at tdd and a trivial run
opens its merge request with nothing validated. tdd also needs a test
framework it knows: node:test, jest on jest-circus, vitest, or RSpec via
rspec-rails.

Gotchas on a first run:

- The worktree holds only what git tracks, so it starts without installed
  dependencies (`node_modules`, a bundle path). A target whose validation
  needs them names the install in `setupCommands` (`npm ci`, `bundle
  install`), which runs once when the worktree is created; without it the
  validation commands fail on a missing binary that no code change fixes.
- devpipe's own `npm test` needs a git checkout: one repository test lists
  files with `git ls-files`, so it fails in a source archive downloaded
  without `.git`. `npm run release` needs one too: it stamps the snapshot
  with the commit it was built from, and refuses a working tree with
  uncommitted changes. Clone the repository instead.

The run works in its own git worktree and branch; your checkout is never
touched. In a terminal it waits for your `approve` at the plan stage and,
on standard and deep runs, again at solution and tdd (`--no-interactive`
runs them unattended); between those it continues until a merge request is
open or a gate halts it.

## How a run flows, in detail

`devpipe "add rate limiting to the API" [--issue 42]`

1. **Route** — a tool-less Haiku call rates the task `trivial | standard |
   deep` (upward-biased: underestimating costs more than overpaying). On an
   `--issue` run the ticket is recorded as `issue.md` (at most 20 remote
   links); when it and `issue-extras.md` together are over 10000 characters, a
   tool-less Sonnet call first writes `issue-summary.md`, which the router
   rates; without one it rates `issue.md` and the child tickets in
   `issue-extras.md` (plan reads the record either way). A summary over 66%
   of its input halts for you to trim it; a failed one continues on issue.md. This
   first tier sets plan's model. Once plan's gate passes, a second Haiku call
   rates `requirements.md` beside the first tier (`prompts/router-requirements.md`,
   still upward-biased); its tier sets every later stage's model and the trivial
   skips. A move of one rung applies on its own; two rungs (trivial ↔ deep) halts
   before research with a `--route-tier <second>` resume to approve and a
   `--route-tier <first>` one to keep; a failed or unparseable second answer halts
   with no fallback tier. Each tier picks models from the table in `src/routing/router.ts`;
   both ratings are recorded in `complexity.md`, line 1 the tier in force — edit
   it before a resume to override (a hand edit binds; no further rating happens),
   or delete it to rate both passes again.
2. **Isolate** — the run gets branch `devpipe/NNNN-slug` and a git worktree
   under `~/.devpipe/worktrees/`. Every stage, hook, code change, and working
   spec lives there (specs excluded via `.git/info/exclude`, never tracked);
   your checkout is never touched. Open the worktree folder to read or edit
   specs at a halt and to run the change — a branch can be checked out in only
   one worktree, so don't switch your checkout to it. Publishing copies the
   working specs (with their git history) to `~/.devpipe/archive/` as a draft,
   so a worktree removed by other tools costs only later spec edits. Merge
   without deleting the local branch; then `devpipe cleanup` refreshes the
   archive from the worktree, adds `cleanup.md` (the final record) and removes
   the worktree and branch; runs with an open MR, uncommitted changes or
   unpushed commits are kept and the reason printed (a worktree whose run
   failed before its spec folder existed is kept as `no spec folder (run
   never started)`; `devpipe cleanup <NNNN-slug> --force` removes it), and
   with no run worktree at all it exits 1. Every run that got a number logs
   one line to `~/.devpipe/runs.jsonl`, including start-up failures and
   Ctrl+C. `--no-worktree` opts out. Friction a stage meets in devpipe
   itself goes one line each into the spec folder's `observations.md`;
   code harvests new lines into `~/.devpipe/observations.jsonl`
   (`DEVPIPE_OBSERVATIONS_LOG` overrides) after every stage, halts and
   errors included, Ctrl+C excepted.
3. **Plan** — writes `requirements.md`. Interactive in a TTY: the agent
   drafts, you adjust in conversation, type `approve` to end the stage.
   Unresolved `OPEN:` lines halt the run for you to answer in the file.
4. **Research** — investigates the codebase, writes `research.md` with
   file:line references. Either of plan/research may emit
   `NEEDS-WEB: <question>`, which invokes the bench web-research stage.
   NEEDS-WEB rounds are capped at 1 per emitting stage; a question still
   open after its round halts the run with the unresolved lines.
5. **Solution** — writes `solution.md`: a build verdict first ("should this
   be built at all"), then up to four archetype designs (quick-and-dirty /
   robust / cheap-and-efficient / status-quo). Ends with
   `DECIDED: solution <slug>` or halts on a divergence `OPEN:`. Trivial-tier
   runs skip it with a zero-token status-quo stub.
6. **TDD** — writes the tests first, each under its framework's
   expected-failure marker (node:test, jest, vitest, RSpec), and `plan.md`
   mapping every acceptance criterion to its tests. An existing test is
   rewritten, under the same marker, when the requirements change what it
   asserts; review is told which files. Interactive in a TTY.
   Code confirms the tests fail and strips the markers before implement
   starts. Trivial-tier runs skip it.
7. **Implement** — makes the change, logs decisions and departures to
   `implementation-notes.md`.
8. **Validate** — a code gate, not a stage: runs `validationCommands` from
   the target repo's `.devpipe.json`. Each command ends pass, warning or
   fail: a passing command's lines that open `<tool> warning: ` (devpipe's
   own `coverage warning: …`) are printed as a warning and fail nothing.
   Failure feeds the report back to
   implement and escalates its model one rung (haiku → sonnet → opus →
   fable). Auto-escalation is capped at one rung above the run's starting
   model and never enters fable on its own — beyond that implement gets one
   retry on the same model, then the run halts and the printed resume
   command's `--implement-model` flag is the approval.
   Retries are capped at 2. A failure unchanged since the previous attempt
   (same commands, same output once ANSI codes, durations and timestamps
   are masked) after a retry that left the worktree as it was halts at once
   as a stall. A tdd marker or placeholder left
   in the tests also fails it.
9. **Review** — adversarial by prompt: treats a green suite as a claim to
   verify, audits tests for weakened assertions, probes uncovered edges. Its
   Write/Edit reach only the spec folder (a code guardrail) — it reports,
   never fixes. Writes `review.md` ending
   in `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`; code parses the
   verdict. It also writes `review-tier-1.md`, the map of what a human must
   read; a missing map, 5 or more tier 1 entries, or a map over 160 lines
   halts the run. REQUEST_CHANGES feeds back to implement (also escalating),
   capped at 2 iterations.
10. **Merge request** — Haiku (Read/Write/Edit, spec folder and summary only) writes the feature summary
   `specs/NNNN-slug.md` into the branch and `merge-request.md` from the spec
   docs (never the diff — that is why Haiku suffices), distilling their
   decisions as design notes rather than linking them. The summary carries
   Open Knowledge Format frontmatter (`type: feature-summary`, title,
   description, tags); deterministic code then stamps its provenance
   (`generated`, `sources`), refreshes `specs/index.md` so the summaries
   form an OKF 0.2 bundle any agent can read, pushes the branch (never forced) and opens or updates the MR via the forge
   CLI, recording the outcome in `publish.md`. On `--issue` runs the stage also
   writes `ticket-note.md`, a watcher-facing summary for the source ticket.
11. **Ticket note** — deterministic code posts `ticket-note.md` + the MR
    link to the ticket, or (the unconfigured default) prints the one-shot
    `devpipe ticket-note` command for you to run after reading the note.

Every loop-back (validate → implement, review → implement, NEEDS-WEB →
web-research) is a line of `edges.md` in the spec folder, written by code,
so its cap counts across resumes; the banner of the node it enters shows
the round (`review→implement 2/2 · run 3/5`), and review's banner its round
number. Besides each edge's cap, a run takes at most 5 loop-backs per run
(`maximumLoopBacksPerRun` in `.devpipe.json`). At a cap the run halts; the
first resume after it grants one more batch. Editing or deleting `edges.md`
changes the counts.

Every halt prints the exact resume command
(`devpipe [flags] --spec NNNN-slug --from <node>` — the task is recorded in
the spec folder). Halts that feed back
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

## Entry points

```
devpipe "<task>"  [--issue <ref>] [--stages plan,research,...] [--spec NNNN-slug]
                  [--from <node>] [--no-interactive] [--no-worktree]
                  [--publish-ticket | --no-publish-ticket] [--implement-model <model>]
                  [--retry-context <spec-file>] [--route-tier <tier>]
devpipe review <MR-ref> [--post [--formal]]
devpipe tickets <doc-path> [--post]
devpipe ticket-note <ticket-ref> --spec <NNNN-slug>
devpipe cleanup [NNNN-slug ...] [--dry-run] [--force]
devpipe observe "<text>" [--spec NNNN-slug]
devpipe observe --list | --filed <id> <issue-ref>
npm run pipeline -- eval [--only <name>] [--kind router|stage|summary|tickets]   # from the checkout
```

`devpipe observe` adds your own note on devpipe friction to the observations
log (with `--spec`, also to a live run's `observations.md`, committed;
an archived run is named in the log only). `--list` prints unfiled entries,
newest first; `--filed` marks one filed by appending a line. Filing the issue
stays yours.

`--stages` is the human checkpoint: run `plan,research`, hand-edit the spec,
resume with `implement,review`. It names pipeline stages only — anything else,
`tickets` (that is `devpipe tickets`) and `validate` (the code gate behind
`implement`) included, is refused before the run starts. `--from` takes any node but web-research, which runs on a
`NEEDS-WEB:` line or with `--stages web-research`. Generation and publication are always
separate invocations — a review is posted, tickets are created, and a ticket
note is published only by a second command (or an explicit config/flag
opt-in), never as a side effect of generating them.

## Setup

```bash
npm ci && npm run build
npm test    # builds, then node --test over test/**/*.test.mjs — the free
            # unit suite for the deterministic parsing layer; agent
            # behavior is tested by the paid eval harness, never here
node --test test/tdd/tdd.test.mjs   # one file, after a build; arguments
            # after `npm test --` add to the glob, they do not narrow it
npm run test:coverage   # the same suite under Node's built-in coverage, with
            # source maps: per-file line/branch/function % for src/**/*.ts;
            # fails below the floor, warns (exit 0) below the warning value —
            # both set in scripts/coverage.mjs; CI runs it after npm test, and
            # it is devpipe's own validate command
npm run lint     # Biome over src/, test/ and scripts/: lint rules, format
            # and import order, writing nothing, failing on a warning too;
            # CI runs it first
npm run format   # the same check, writing the format and the safe fixes;
            # exits non-zero while a finding it cannot fix is left
```

The global `devpipe` that `npm link` installs runs `release/`, not `dist/`:
`npm run release` compiles into that folder and copies the prompts and
bundled skills beside the code, with the commit it was built from. Building,
testing or switching branches in the checkout leaves the installed command
alone; it changes only on the next `npm run release`, which refuses a
working tree with uncommitted changes. `devpipe eval` is the
exception — it runs from the checkout (`npm run pipeline -- eval`), since it
measures the prompts being edited. The snapshot still loads the Agent SDK
from the checkout's `node_modules`. `npm link` belongs to one Node
installation: under a version manager (fnm, nvm) run it once per Node version
devpipe is called from. A link made before the release snapshot still points
at `dist/index.js`, which a build leaves non-executable — the shell answers
"permission denied" until `npm link` is run again under that version.

`cp .githooks/post-merge .git/hooks/` (once per clone, optional; again when
the hook changes) turns on a `post-merge` hook that releases whenever a plain
`git pull` or merge moves master, with `npm ci` first when the lockfile
changed; `git pull --rebase` and `git merge --squash` do not fire it. Copy
it, never point `core.hooksPath` at `.githooks`: git would then run whatever
hook files the checked-out tree holds, a pull request's included. Pull while
no devpipe run is in flight when the lockfile changed: `npm ci` empties the
`node_modules` a running command loads from.

`cp .githooks/pre-commit .git/hooks/` (same terms) turns on a `pre-commit`
hook that refuses a commit whose staged files fail the lint or format check;
`npm run format` fixes what can be fixed. It checks and never rewrites, and
refuses a staged file that also has unstaged changes, since it reads files
from disk. A devpipe run's checkpoint commits skip hooks, and lint is not one
of devpipe's own `validationCommands` — the tdd red check runs those over
test files no formatter has seen — so for a run's change CI is the check.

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
  "maximumLoopBacksPerRun": 5,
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

All keys optional: `forge` falls back to origin-host detection — done at
the start of every run and forge-speaking subcommand, recorded as `devpipe.forge` in the repository's git
config, which every later forge call reads (`git config devpipe.forge` shows
or corrects it) — `tracker`
falls back to the forge's native issues (a bare string like `"jira"` also
works), unset `publishOnMergeRequest` means manual publish. `maximumLoopBacksPerRun`
is read from the run's base commit like `validationCommands`; a value that
is not a positive integer halts the run, and so does a `validationCommands`
that is not a list of strings, at run start; a `setupCommands` that is not
one fails worktree setup. Jira needs
`JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` in the environment;
Bitbucket uses `BITBUCKET_USERNAME`/`BITBUCKET_APP_PASSWORD`.

The target repo must also provide `.claude/settings.json` allowlisting the
stage tools (Bash/Read/Edit/Write/Glob/Grep). Stages load settings and
skills from the run directory only, never from `~/.claude`; devpipe installs its
own `spec-authoring`, `code-search` and `observations` skills there each run (excluded from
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
An implement-only task can name a `retryContextFile` in its seeded spec
folder, so the stage runs on its retry prompt and stops behind validate. A
`tickets` task runs the tickets entry alone on a `documentFile` copied into
the fixture, with no tracker. Seeding is free: the unit suite applies every
task's setup and fails a task whose checks already pass before its stage ran.
Results are committed in `evals/results.jsonl`, tagged with the devpipe
commit that produced them.

## Portability posture

Everything durable is vendor-neutral: specs are markdown, prompts are
markdown, skills are SKILL.md files, search is CLI tools, forge and tracker
access is CLI/REST. The only Anthropic-specific code is the one `query()` call
in `agentSession.ts` and the option shapes its callers build — glue that could be rewritten against
another harness in a weekend without touching the refined prompts, skills,
or specs.

Design rules and the file map live in `AGENTS.md`; what is still unverified
live and the accepted limits in `docs/open-items.md`;
verification history is on each spec's issue. The roadmap is the
[devpipe roadmap](https://github.com/users/StaffOfHades/projects/1) Project.
Every shipped change has a summary in `specs/` (indexed by `specs/index.md`).
A change devpipe ran has a closed `spec` issue holding the requirements it
was built from; one made by hand cites its pull request instead, or the file it
changed when it landed without one.

## License

[MIT](LICENSE)
