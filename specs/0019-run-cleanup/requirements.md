# 0019 — Run cleanup with spec-folder archive

Roadmap item 19. `git worktree remove` deletes the working spec folder silently
(specs/0017), and that folder is the input for the lessons file (roadmap 17).

## Goal

`devpipe cleanup`, run in a target repo's checkout, archives the working spec
folder of every run whose MR merged, removes its worktree and branch, and says
why each other run was kept. Deterministic code, zero tokens, no network write.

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
- AC-8 Every spec folder records the spec format version and devpipe commit it
  was written under; `cleanup.md` repeats the run's version and adds the
  cleanup-time devpipe commit, so a reader never has to guess the format.
- AC-9 Cleanup lints the archived documents against the mechanical rules of
  the spec-authoring skill and the gate parsers; findings are printed and
  recorded in `cleanup.md` as `FORMAT-LINT:` lines, never blocking.

## Decisions

DECIDED: eligibility is the MR state from the forge (gh / glab / Bitbucket
REST), read from publish.md's `MR:` line — the MR is the merge-back and the
only record that the run's work landed; a ticket's state is not (one ticket,
many MRs). Ticket-closed eligibility waits for a run that needs it.

DECIDED: the archive is a copy of the folder, `.git` and audit.log included,
under a root mirroring the worktrees root — the history is the asset the
lessons extractor reads, and `cp` beats a bundle or bare push for simplicity.

DECIDED: `cleanup.md` is committed into the archived spec repo via the same
commit-on-write path as publish.md (src/specRepository.ts:writeSpecFile), with
marker lines (`ARCHIVED-AT:`, `MR:`, `MR-STATE:`, `MERGED-AT:`, `BRANCH:`,
`BRANCH-HEAD:`) so a reader needs no forge call to know how the run ended.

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

DECIDED: the spec format has an explicit version, `specFormatVersion` in
src/specFormat.ts, stamped as `SPEC-FORMAT:` + `DEVPIPE-COMMIT:` lines into
base-commit.md at run start (the run is what wrote the documents) and echoed
in cleanup.md — a version only means something if bumping it is a rule, so
AGENTS.md names the bump alongside the eval rule for prompt and skill changes.

DECIDED: the marker-line parsers move from src/pipeline.ts to
src/specFormat.ts (re-exported for the gates) so the format has one owner:
version, parsers and lint change together.

DECIDED: the archive is never rewritten to a newer format — a rewrite would
show in its history as if the run had written it, and a model rewrite would
alter what reviewer and human actually said. Readers (the lessons extractor)
adapt on `SPEC-FORMAT:`; a normalized view, if ever needed, sits beside it.

DECIDED: the lint is warn-only and mechanical — line cap, code fences, marker
words without the `MARKER:` shape, unresolved `OPEN:`, verdict count, MR title,
requirements.md present. Content judgement stays with the reviewer.

DECIDED: the spec-authoring skill stops calling the folder "discarded" and
names colon-less marker words as lint drift; the devpipe-handoff skill gains a
cleanup row and the archive path. No regression eval: neither edit changes
what a stage does — one is a factual correction, the other is user-level.

## Out of scope

- Review workspaces (`~/.devpipe/reviews/`, detached, no spec) and
  `--no-worktree` runs (spec folder in the checkout, no branch): by hand.
- Lessons extraction from the archive (roadmap 17) and the archive's own
  retention; format migration of archived documents (reader-side by design).
- Linting the working folder during a run (a gate on format would stop runs
  over a stray fence); the lint runs once, at archive time.

## Verification

Unit suite: test/specFormat.test.mjs (stamp, version parse, every lint rule on
clean and drifted documents); test/cleanup.test.mjs on a temp checkout with a
bare origin and real run worktrees, MR state injected — merged-and-clean
archives (history, cleanup.md with stamp and lint lines, exclude line, branch,
worktree checked); open, dirty, ahead and unpublished runs kept with reasons;
dry-run inert; `--force` by name; numbering honors the archive. Live
2026-10-30: `--dry-run` on AegleReWrite classified 0003 removable, 0002 dirty,
0004 open as expected; the real removal is the owner's call.
