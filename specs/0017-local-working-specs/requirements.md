# 0017 — Local working specs, committed summary

Supersedes the "specs travel with the branch" layout of specs/0006 and the
history-filtering publish step drafted on 2026-10-24 (never committed).

## Goal

Working spec documents are scratch for the agents of one run: they must not
reach the branch, the remote, or the MR. What lasts is one short summary per
feature, reviewed and merged with the code. The developer can still inspect
and edit the working specs in their own checkout at any halt, and the agent is
told when they did.

## Decisions

DECIDED: working specs live in the developer's checkout at specs/NNNN-slug/,
not in the run worktree — halts are when the human reads and edits them, and
their lifetime must not be tied to worktree cleanup (QA can surface issues
long after merge). Stages reach them through additionalDirectories.

DECIDED: the project repo never tracks them: one exact-path line per run
(/specs/NNNN-slug/) goes into .git/info/exclude — local, never committed, and
shared by every worktree. A blanket specs/*/ rule would hide hand-written
spec folders such as devpipe's own.

DECIDED: each working spec folder is its own git repository, so the audit
trail (CLAUDE.md principle 6) holds for spec writes; audit.log is ignored
inside it. One repo per folder because specs/ itself holds tracked summaries.

DECIDED: the checkpoint hook routes each Edit/Write to the repository that
owns the file and, in the spec repo, commits only that file — a concurrent
human edit must not be swept into an agent checkpoint.

DECIDED: deterministic code that writes into the spec folder (issue.md,
complexity.md, the trivial solution stub, validation.md, publish.md) commits
immediately, so anything uncommitted when an agent stage starts is a human
edit by construction.

DECIDED: before every agent stage, uncommitted spec changes are committed as
`human: edit <files>` and the stage prompt is prefixed with a notice naming the
files, declaring them authoritative, and carrying the diff capped at 4000
characters (file list only beyond the cap — token budget).

DECIDED: the merge-request stage writes the summary at specs/NNNN-slug.md in
the run worktree (tracked, merged with the code; its NNNN- prefix keeps spec
numbering intact after run branches are deleted) and merge-request.md, whose
first `# ` line is the MR title. Read/Write only — no Bash.

DECIDED: pushing and opening the MR move into deterministic code after the
stage (src/publish.ts): plain push of HEAD to the run branch, then create or
update the MR (gh pr create/edit, glab mr create/update, Bitbucket REST
create). Outward-facing actions stay out of prompts; the push is never forced.

DECIDED: a rejected push (remote has commits the local branch lacks) records
PUSH-SKIPPED with a pull-and-resume instruction instead of a bare error.

DECIDED: runs from before this spec migrate on resume: a spec folder found in
the worktree but not the checkout is copied out, untracked on the branch, and
committed as `devpipe: move working specs out of the branch (specs/0017)`.
Old commits keep their spec files; history is never rewritten.

DECIDED: spec files written through Bash (heredocs) are checkpointed by a
Bash PostToolUse hook, only when the command names the run's spec folder —
found live: unhooked Bash writes read as human edits; the name match keeps an
unrelated Bash call from sweeping a concurrent human edit into the commit.

DECIDED: path comparisons canonicalize with realpath — found by the eval
harness: agents report /private/var/… while devpipe holds /var/… on macOS,
and the unresolved compare misrouted every spec write.

DECIDED: in --no-worktree runs the checkout is the execution directory; the
same exclude line and spec repo apply. A spec folder already tracked there
(eval fixtures) is adopted, not untracked.

DECIDED (supersedes the checkout location above, 2026-10-24): working specs
live in the run worktree at specs/NNNN-slug/ — the developer reviews and runs
the change there, so its reasoning belongs beside it; same exclude line and own
repo; no additionalDirectories. Lifetime is the worktree's: `git worktree
remove` deletes the folder silently (verified), and cleanup stays a manual,
post-merge or post-QA decision. --no-worktree runs keep them in the checkout.

DECIDED: resume migrates both earlier layouts into the worktree — tracked on
the branch (pre-0017: untracked in one commit) or kept in the checkout (0017's
first cut: moved in).

## Acceptance criteria

- AC-1: after a run, `git status` in checkout and worktree shows no spec files;
  the pushed branch contains specs/NNNN-slug.md and no specs/NNNN-slug/.
- AC-2: every agent write to a spec file is a commit in that folder's repo;
  audit.log is never committed. (unit)
- AC-3: a file edited by hand between stages is committed as human and named in
  the next stage's prompt; code-written spec files never are. (unit)
- AC-4: a hand edit made while a stage runs is not included in that stage's
  checkpoint commit. (unit)
- AC-5: the merge-request stage has no Bash; code pushes without force and
  opens or updates the MR; no origin → PUSH-SKIPPED, run still completes.
- AC-6: resuming a pre-0017 run untracks its spec folder with one commit and a
  fast-forward push; a checkout-layout folder moves into the worktree. (unit)
- AC-7: full eval harness passes.

## Out of scope

- Worktree cleanup on merge or ticket close (stays manual).
- Pruning old working specs; a --related-spec flag for follow-up runs.
- Pulling remote-side commits back into the run branch automatically.

## Verification status

2026-10-24: 62-test unit suite (AC-2..4 plus push/skip/never-force, symlinked
paths, Bash writes, migration). Full eval harness pass, $1.48 (AC-7); evals
run --no-worktree, so they cover the adopted-tracked-spec and PUSH-SKIPPED
paths. Live on AegleReWrite PR #4 (AC-1, AC-5, AC-6): resume --from
merge-request migrated the pre-0017 specs in one commit, Haiku (Read/Write
only) wrote a 60-line summary and a description free of internal refs, code
pushed fast-forward and updated the PR — its only specs/ file is the
summary; checkout and worktree status clean. The never-force refusal fired
live too: the branch had been force-pushed by hand mid-migration, and the
push was skipped with the pull-and-resume message. Untested: glab/Bitbucket
MR creation, the human-edit notice in a real halt/resume. Amendment: unit only.
