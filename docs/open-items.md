# Open items

What is still unverified live, accepted as a limit, or waiting on later work. Read the section for the area you are changing; add an item your change opens, delete one it closes. Only what is still open — the dated verification history lives on each spec's issue and in the summaries' Verification and Untested sections; history with no spec is on #36, the 2026-11-14 gate work on PR #3.

## Unverified live (as of 2026-11-29)

### Forges and trackers

- Forge contract (2026-12-16): the code that uses the contracts is unit-tested with in-memory stand-ins; the forge classes in `src/forge/` have no unit tests of their own — no publish, review post, cleanup status read or ticket write has run live through it. Call shapes that changed: review bodies reach `gh pr comment` / `gh pr review` through `--body-file -` (stdin) and Bitbucket comment and issue bodies through `--data-binary @-`. No real run has written the `devpipe.forge` record yet. The `Tracker` contract (`src/trackers/`, same date) moved the ticket reads and writes without changing a call; `JiraTracker`'s writes have no unit tests of their own.
- GitLab, Bitbucket and Jira paths everywhere (issue fetch, MR create and state lookup, review post, tracker writes, Jira transitions): code-complete, never run — no credentials.
- `devpipe review --post --formal` (GitHub forbids formal reviews on your own PR); cross-fork PR fetch.
- Configured `publishOnMergeRequest` (only the flag override exercised).
- Ticket context (0030): GitHub verified live 2026-12-05 (node keys, comment paging, unknown-field fallback text); GitLab and Jira are unit-tested against fake glab/curl only, never run, and a live `devpipe --issue` run start is untried. Stubbed, UNCONFIRMED shapes: glab `references.full` and the notes `activity_filter`; the GitLab work-item hierarchy query (`workItems(iid:)`, `reference(full: true)`, `children.count`, DESCRIPTION widget) and whether `glab api graphql` exits non-zero on a field error (it prints a failure line if so); Jira's embedded comment page, the comment endpoint's `orderBy=created`, `/search/jql` vs `/search`, remote-link `object{url, title}`.
- Bitbucket Issues were removed by Atlassian on 2026-08-20 (endpoints answer 410): `--issue` on a Bitbucket tracker fails at the fetch; dropping the path or pointing Bitbucket repos at Jira is a follow-up issue.

### Research tooling

- claude-context MCP env var names for the Ollama embedding provider.

### Interactive sessions

- Interactive sessions in a real terminal: the document-following prompt (reply / numbered OPEN: lines with file:line and the wrapped-sentence hint / approve) and an interactive solution session.

### Gates, halts and escalation

- Escalation: declining with `--retry-context` and retry-cap exhaustion.
- Halts never fired live: plan usage limit, turn cap, stage-ended-early, validation timeout.
- Loop-back record (0046): `edges.md` counts, cap halts, the resume grant and the validate stall halt are covered by fake-CLI unit tests only; the stall mask is untested against real jest, vitest and RSpec output. The stall's worktree check sees HEAD, `git status` and the uncommitted tracked diff: an edit to an untracked file the checkpoint hook did not commit is invisible to it, so such a retry can still halt as a stall. A worktree whose status or uncommitted diff passes 256 MB, or a git failure while reading them, gets no fingerprint, so that failure never halts as a stall and only spends retries the cap bounds.
- All of PR #3 beyond the unit suite: gates on `--stages` runs, review-round retirement, base-commit validation config, `task.md` resume, non-owning shell refusals, stage leftovers set aside, `tokenUsage` in a live run-log line.

### Archive and cleanup

- Publish-time archive (0026): never taken live, nor a `--delete-branch` worktree loss recovered from it; the `--stages` merge-request wiring and the end-of-run message in a full run are unit-untested.

### Signals and run start

- Run-start logging and interrupts (0027): SIGINT/SIGTERM in a real stage session and at an interactive prompt (readline forwarding), an interrupted node keeping its finished stage entries, Ctrl+C during a real push, MR or ticket note, a forced spec-less cleanup — unit-tested only, with a fake stage CLI, fake setup commands and fake `git`/`gh`.
- specFormat split (0044, 2026-12-18): verbatim moves into five files, unit-tested only; no run has read a marker, linted a spec folder or gated a review map from the new files.
- Folder layout (0042, 2026-12-18): every `src/` file but the entry and the flag parser moved into a folder; prompts, bundled skills, the eval root and the devpipe commit stamp are found two levels above the compiled file now — prompt and skill loading run in the unit suite, the eval root and the commit stamp do not, and no run has executed.
- Standalone stage runner (0041, 2026-12-18): `devpipe review` and `devpipe tickets` on `runStandaloneStage` — only the tickets failure path runs in a test (harvest and run log line); a successful run of either, and the review command end to end, are untried.
- Pipeline split (0040, 2026-12-18): `src/pipeline.ts` became `src/pipeline/` and `src/routing/tierResolution.ts` by verbatim moves, unit-tested only; no run has executed from the new module paths.
- Transition table (0047, 2026-12-20): one interpreter running `pipelineTransitionTable` for full and `--stages` runs replaced both loops and the 0039 gate table; live only through the eval pass at 420fe73 (2026-12-20, 25 of 25) and the stage evals at 91321e6 (10 of 11, the miss a format-lint finding that passed on rerun): full runs to completion, `--stages` runs, halts on open questions and on a review requesting changes; loop-backs, NEEDS-WEB rounds, escalation, the validate stall and resumes are unit-tested only (fake CLI runs of both modes, the existing halt and resume suites). A `--stages` list naming anything but an agent stage (`tickets`, `validate`, a typo), and `--from web-research`, are refused before the worktree and the router — unit-tested only (runPipeline and the CLI), as are the NEEDS-WEB cap halt's round-skip line and the resolver's refusal of stopping rows on merge-request.
- Publish order (0047, accepted limit): push, MR creation and the ticket note run inside merge-request's node action, ahead of that node's marker, exit and edge rows; the table resolver refuses marker and exit rows there and any edge row that halts or loops back, so no gate can sit between the merge-request stage and the push until publish moves behind them — follow-up ticket, before named workflows (#18).
- Session seam (0038, 2026-12-17): the interactive session's move onto `openAgentSession` and `stageSessionOptions` has no test (TTY only) and no live run; the router now turns a thrown session error into a usage-limit halt when the limit was reached, as the summary and stages already did — no test fires it.
- Git runner (0037, 2026-12-17): the moves to `src/platform/git.ts` are unit-tested only — no run has executed since, so worktree creation, spec commits, the base commit record and the publish branch lookup are untried live; `git rev-parse` failures for the last two now carry stderr in the thrown error instead of printing it.

### Router

- 5.6 models (0049): no stage, eval task or pipeline run has gone through `claude-opus-5-6` or `claude-sonnet-5-6` — one tool-less call per model succeeded (2026-12-26); stage behavior waits on a `devpipe eval` pass.
- Router level 2 input (ticket text on `--issue` runs, forced re-rating from issue.md) and the router self-report (CONTEXT-LEVEL / CONTEXT-SUFFICIENCY, complexity.md and run-log `routing`): unit-tested only beyond the router evals (`router-ticket-title-understates` passes live, over by one).
- `runPipeline`'s eval tier-pin forwarding has no unit test (seen working live).
- Second routing pass (0032): never ran live — ordering, resume matrix, holds, `--route-tier` and the run log are unit-tested with injected classifiers and a fake stage CLI. The three `router-requirements-*` evals ran once each on 2026-12-17 (the downgrade five times: four trivial, one standard); whether the second pass fixes the first's near-constant deep, and how often the two-rung halt fires (run-log outcome `halt: route tier jump`), is unmeasured.
- Ticket summary (0031): the summary step inside a real `--issue` run and its 66% halt never ran live — unit-tested with a stubbed call and a fake claude binary (Ctrl+C included); the summary call itself ran against the real CLI only through the eval (2026-12-07), on a 2.2 KB fixture, so no summary of a real ticket over 10000 characters exists yet. plan's line telling it to skip issue-summary.md has no eval: no stage fixture holds a summary. The router's child-section parse of issue-extras.md never read real GitLab or Jira extras.

### Review

- Review map (0024): the two evals (`review-map-tiers-weak-test`, `merge-request-names-review-areas`) never shown failing on the old prompts; AC8 halts, the stage-end map check and standalone map/note/`--post` body unit-tested only.

### Solution and tdd

- The plan.md rule behind halt-on-divergent-solutions has one passing sample.
- TDD stage (0025): `tdd-writes-marked-failing-tests` never shown failing without the stage; the implement and review tdd prompt additions have no eval; the interactive tdd session and its halts (AC2c, AC7a, AC7b, red check) never fired live. The red check and unmark ran live only against node:test on Node 26.12 under `npm test` (the leftover check and subtest ordering are unit-tested only); jest, vitest and RSpec never run (the RSpec JSON path is unit-tested with a fake runner) — SPEC_OPTS adding vs replacing formats, `pending_message` values for marked and skipped examples (read from RSpec's source), jest-circus judged by dependencies, vitest `import()` of a missing file failing inside the test.
- TDD changing existing tests (0034): `tdd-changes-existing-test` passed once (2026-12-17), on node:test, and failed once on master's prompt (81d4b23, same day); no real run has done it; the red check on a rewritten existing test is unit-tested only (node:test for real, RSpec with a stand-in runner), and the review sentence naming those files has no eval. That sentence is file-level: any removed line in a tdd-touched test file names it (an import, a shared helper), so review reads the diff for which tests moved. A tdd round that only deletes tests halts at the red check (no marked test), an existing test edited without a marker that still passes is caught by review alone, and an existing node:test test that already carries an options object (`{ timeout: … }`) has no canonical marker form — changing it halts at the static check.
- tdd split (0044, 2026-12-18): verbatim moves into five files, unit-tested only; the red check at implement's entry has not run from the new files in a real run.

### Observations

- Observations (0028): `solution-records-devpipe-friction` never shown failing on the old prompts; harvest after a normal stage end, after a halt and at standalone review, `devpipe observe` and the eval harness's `DEVPIPE_OBSERVATIONS_LOG` isolation are unit-tested or read only — no live run has written an observation yet.

### Repository and docs

- Coverage (0048, 2026-12-21): `npm run test:coverage` never ran below a warning value or a floor outside a local check — the `::warning::` annotation on a PR and its closing lines inside a real devpipe validate failure report are unseen, as are the build-failure, signal and spawn-error exit paths (no test exercises them) and the tdd red check run through the coverage command (its reporter flags in `NODE_OPTIONS` beside the script's own); `--enable-source-maps` as a runner flag alone (not `NODE_OPTIONS`) never measured. `src/tdd/tddReporter.ts` reads low (0% functions) by design: it runs in a `node --test` runner process V8 coverage never records, a permanent undercount inside the totals. Validate prints a passing command's warning lines as its warning outcome (checked with a local validate call, never in a full run). Waiting on later work, no issue filed: those lines never reach review's prompt, so devpipe's own agents do not see the warning tier (needs a prompt change and an eval).
- Public release (0045, 2026-12-19): the README's mermaid diagram and quick start (`npm link`, a first run in a foreign repository) were never run on a clean machine; no run has gone through a `release/` snapshot. The `post-merge` hook's refusal on a working tree with uncommitted changes has not been seen live.

## Accepted limits and costs

- Public release (0045): the README's figures table (line and eval counts, run cost) is hand-written and no test checks it. `npm test` and `npm run release` fail outside a git checkout (a source archive without `.git`): the test-name guard lists files with `git ls-files`, the release stamps its commit from git. A devpipe run on devpipe that changes the specs index rendering (`renderSpecsIndex`, `summaryIndexEntry`) passes validate, then the installed release rewrites `specs/index.md` in the old shape after merge-request, and CI fails `specsIndex.test.mjs` until the index is restored by hand. The `post-merge` hook's `npm ci` empties `node_modules` under a devpipe run in flight; a release mid-run swaps the tdd reporter and commit stamp that run reads by path. `npm run release` refuses any uncommitted or untracked file, also from the `post-merge` hook; that may prove too strict (a stray scratch file blocks a release that would not have copied it) and need tuning — narrowing the check to what the snapshot reads, or a flag. A devpipe run whose tdd stage adds or changes a test inside `evals/fixtures/` halts at the red check — the test script's glob leaves fixture suites out and the nested fixture run carries no tdd reporter — so fixture tests are written by hand. Eval fixtures that declare dependencies are skipped by `evalFixtures.test.mjs`, their baseline unchecked. `devpipeVersion` hashes in `evals/results.jsonl` from before the 2026-12-19 history rewrite name commits outside the published history; the file is append-only and stays as written.
- Haiku rewrites the summary 2–3 times per merge-request stage, each a checkpoint commit.
- A heredoc or quoted text containing a denied command name is refused.
- Ticket summary (0031): the summary eval's fixture is 2.2 KB, below the 10000-character trigger, so no eval covers a summary of the size real runs make; the router rates model-written text, so a lossy summary can change the tier (issue.md stays the record plan trusts).
- Ticket context (0030): the router keeps a 20000-char head of issue.md plus issue-extras.md's child sections, read only when no summary was written (a failed one, or a record under 10000 characters); it drops the children, then the comments, first; raise it only on evidence. A stray GitHub or GitLab `#N` (a heading, a PR number) prints a failure line; every Jira key-shaped word costs one probe. Mentions take linked-ticket slots before they are probed, so a dead mention can push a real one to reference-only. A ticket read up to twice with a 1 s pause and a 30 s per-call timeout can stall run start for about a minute per part on a hung tracker. Jira Cloud's `/search/jql` has no total, so more than 100 children undercount. Children are read in one page of 100 (GitLab, Jira): beyond that they are counted as omitted but not listed by reference. Remote links are capped at 20 after deduplication; the rest are counted, never listed, so a low-ranked link (a dropped comment's) is lost to plan. A closing PR listed by reference only has no title, since gh's `closedByPullRequestsReferences` carries none.
- A large untracked build output left by a non-owning stage is moved into the spec folder.
- A SIGTERM sent to devpipe's pid alone, not its process group, during sync work is logged against the step where it lands, and publish can open the MR before the interrupt is written (0027). Ctrl+C is attributed correctly.
- A setup, validation or publish child killed by SIGINT or SIGTERM counts as a user interrupt even when devpipe got no signal, so a watchdog kill skips the validation retry and exits 128 + n (0027). A validation timeout stays a named failure.
- A Ctrl+C that lands just as one command of a setup or validation shell line exits normally can be swallowed by that shell: the line runs on and devpipe, blocked on it in `execSync`, exits only when it ends (0027; found by 0046). Inferred from one flaky unit failure and a `/bin/sh` probe (5 of 600 signals survived after `touch`), never reproduced in devpipe itself.
- Observations (0028): a line edited in place is logged again as a new entry (stored verbatim, the id is content); a line a human types into `observations.md` after the last stage, or during an interactive session before the agent's next checkpoint sweeps it, is never harvested or is attributed to the stage — `devpipe observe` is the path for human notes. tickets and standalone review attribute every new line in their folder to their one stage.
- Module split (0044): `src/specification/` exports 61 names and `src/tdd/` 34 where the two single files exported 54 and 20 — helpers once private to a file are visible to their folder, and the red check reads twelve marker internals of `tddMarkers.ts`. They were exported for file size, not as an interface.
- On subscription auth `total_cost_usd` is API-equivalent — run-log and eval costs are a proxy, not spend.
