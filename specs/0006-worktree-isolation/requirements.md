# 0006 — Worktree isolation for pipeline runs

## Goal

A pipeline run never touches the user's checkout. Each run gets a dedicated git
worktree on its own branch (`devpipe/NNNN-slug`); every stage, the validate node,
and the checkpoint hook operate there. The merge request is the merge-back path.

## Acceptance criteria

- AC-1: a new run creates branch `devpipe/<specDirectoryName>` from HEAD and a
  worktree under `~/.devpipe/worktrees/<repoBasename>-<pathHash>/<specDirectoryName>`.
- AC-2: all stages, the validate node, hooks, and the spec directory use the
  worktree path; the original checkout's files, index, and branch are untouched.
- AC-3: checkpoint commits land on the run branch only.
- AC-4: resuming with `--spec` reuses the existing worktree; if the worktree was
  pruned but the branch exists, it is re-added from the branch.
- AC-5: spec numbering cannot collide across unmerged runs — the next number is
  max(specs/ in the checkout, existing devpipe/* branch numbers) + 1.
- AC-6: `--no-worktree` restores in-place execution (current behavior).
- AC-7: optional `setupCommands` in `.devpipe.json` run once on worktree creation
  (dependency install); a setup failure fails the run before any stage spends tokens.
- AC-8: halt messages print the worktree spec path, so the resume flow needs no
  reconstruction.

## Constraints

- Plain `git worktree` / `git branch` via execFileSync; no new dependencies.
- The run sees HEAD only — uncommitted changes in the checkout are invisible to it
  by design; isolation is the point.
- `pipeline-start` is tagged inside the worktree on run creation (same commit as the
  branch point); the review stage's diff behavior is unchanged.
- Target repo must be a git repository with at least one commit (already required
  by the tag step).

## Out of scope

- Worktree/branch cleanup tooling — `git worktree remove` and branch deletion stay
  manual until usage shows what auto-cleanup should look like.
- Concurrent runs against one repo (the shared pipeline-start tag already forbids
  this; unchanged).
- Copying uncommitted checkout state into the worktree.

## Open questions

OPEN: Where should worktrees live — inside the repo (gitignored) or global?
DECIDED: global `~/.devpipe/worktrees/<repoBasename>-<pathHash8>/` — mirrors the
run-log location, needs no gitignore cooperation from target repos, and the path
hash disambiguates same-named repos.

OPEN: Should worktree mode be opt-in or the default?
DECIDED: default, with `--no-worktree` opting out — isolation protecting the
checkout must not depend on remembering a flag.
