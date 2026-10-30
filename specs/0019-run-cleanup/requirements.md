# 0019 — Run cleanup with spec-folder archive

Roadmap item 19. Closes the gap specs/0017 opened: `git worktree remove`
deletes the working spec folder silently, and that folder — `human: edit`
commits, verdicts, escalations — is the input for the per-repo lessons file
(roadmap 17). Cleanup has been manual since specs/0006.

## Goal

`devpipe cleanup` run in a target repo's checkout removes the worktree and
branch of every run whose MR has merged, archiving the working spec folder
first, and tells the human why each other run was kept. Deterministic code,
zero tokens, no network write.

## Acceptance criteria

- AC-1 For each run worktree of the repo (branch `devpipe/NNNN-slug` under
  `~/.devpipe/worktrees/<repo>-<hash>/`), the MR named by the spec folder's
  publish.md is looked up; a merged MR makes the run eligible.
- AC-2 An eligible run is archived before anything is removed: the spec
  folder is copied with its git history to
  `~/.devpipe/archive/<repo>-<hash>/NNNN-slug/`, uncommitted spec edits are
  committed as `human: edit` first, and a `cleanup.md` recording the MR, its
  merge time, the branch head and the archive time is committed on top.
- AC-3 After archiving, the worktree is removed, the local branch deleted,
  and the run's `/specs/NNNN-slug/` exclude line dropped. The remote branch
  is never touched.
- AC-4 A run is kept, with a one-line reason, when its MR is open or closed
  unmerged, when it has no publish.md or no MR line, when the worktree has
  uncommitted changes, or when the local branch is ahead of its tracking ref.
- AC-5 `--dry-run` prints the same decisions and changes nothing.
- AC-6 `devpipe cleanup <NNNN-slug> --force` archives and removes a named run
  regardless of MR state and worktree status; `--force` without a name is a
  usage error.
- AC-7 Spec numbering never reuses an archived run's number.

## Decisions

DECIDED: eligibility is the MR state from the forge (gh / glab / Bitbucket
REST), read from publish.md's `MR:` line — the MR is the merge-back and the
only record that the run's work landed; a ticket's state is not (one ticket,
many MRs). Ticket-closed eligibility waits for a run that needs it.

DECIDED: the archive is a copy of the folder, `.git` included, under a root
that mirrors the worktrees root — the lessons extractor (roadmap 17) reads
git history, so the history is the asset, and `cp` of a repo is simpler and
more robust than a bundle or a bare push. audit.log rides along: it is the
unfiltered audit trail.

DECIDED: `cleanup.md` is committed into the archived spec repo through the
same commit-on-write path as publish.md (src/specRepository.ts:writeSpecFile),
with marker lines (`ARCHIVED-AT:`, `MR:`, `MR-STATE:`, `MERGED-AT:`,
`BRANCH:`, `BRANCH-HEAD:`) so a reader needs no forge call to know how the run
ended.

DECIDED: the branch is deleted with `-D` — a squash merge leaves the branch
unmerged in git's eyes; the forge's merged state is the evidence. The remote
branch is left alone (forge auto-delete or the human's choice): devpipe pushes,
it never deletes remotely.

DECIDED: a dirty worktree or a branch ahead of `origin/<branch>` keeps the run
without `--force` — uncommitted or unpushed work in a worktree is the human's
and cleanup must not be the thing that loses it. No fetch is made: the local
tracking ref as it stands is the comparison, cheap and offline.

DECIDED: `--force` applies only to named runs. The unnamed form is safe to run
on a cron or by habit; discarding an unmerged run is an explicit act per run.

DECIDED: `DEVPIPE_HOME` overrides `~/.devpipe` for the worktrees, reviews and
archive roots (src/worktree.ts:devpipeHomeDirectory) so the unit suite never
writes under the real home; the run log keeps its own `DEVPIPE_RUN_LOG`.

DECIDED: nextSpecDirectoryName counts archived run numbers alongside checkout
specs and run branches — a force-cleaned run has no summary on main, and
reusing its number would collide with its archive folder.

## Out of scope

- Review workspaces under `~/.devpipe/reviews/` — detached, no spec, cheap to
  recreate; a `cleanup --reviews` flag if they ever pile up.
- `--no-worktree` runs: their spec folder lives in the checkout and has no
  branch to remove; archive by hand.
- Lessons extraction from the archive (roadmap 17) and the archive's own
  retention.

## Verification

Unit suite: test/cleanup.test.mjs on a temp checkout with a bare origin and a
real run worktree, MR state injected — merged-and-clean removes and archives
(history, cleanup.md, exclude line, branch, worktree all checked); open, dirty,
ahead-of-origin and unpublished runs are kept with reasons; dry-run changes
nothing; `--force` by name removes a dirty open run; numbering honors the
archive. Live 2026-10-30: `--dry-run` on the AegleReWrite checkout classified
0003 (merged, clean) as removable and kept 0002 (merged, dirty worktree) and
0004 (MR open) with the expected reasons; the real removal is the owner's call.
