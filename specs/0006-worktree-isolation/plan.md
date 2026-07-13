# Plan — worktree isolation

Running decision log, implementation 2026-07-13.

- DECIDED: the whole run is isolated, not just implement — the checkpoint hook was already committing on the user's current branch (a mutation of their history), validate/review must see implement's output anyway, and merge-request already wants a branch to push; the MR is the merge-back
- DECIDED: new src/worktree.ts owns branch naming, worktree paths, ensure/reuse, and setupCommands; pipeline.ts only swaps workingDirectory for executionDirectory
- DECIDED: worktrees live under `~/.devpipe/worktrees/<repoBasename>-<sha256[:8] of repo path>/<specDirectoryName>` — mirrors the run-log location, no gitignore cooperation needed, path hash disambiguates same-named repos
- DECIDED: `git worktree prune` runs before every add — a manually deleted worktree directory otherwise blocks re-adding at the same registered path
- DECIDED: reuse is detected by `<worktreePath>/.git` existing; if only the branch survives, the worktree is re-added from it (resume after prune)
- DECIDED: setupCommands (new optional `.devpipe.json` key) run only when the worktree directory was just added — fresh worktrees lack node_modules; a setup failure throws before any stage spends tokens and lands in the run log as an error outcome
- DECIDED: spec numbering is max(specs/ in the checkout, devpipe/* branch numbers) + 1 — spec dirs now live on unmerged run branches, so counting the checkout's specs/ alone would collide
- DECIDED: the run branches from HEAD; uncommitted checkout changes are invisible to the run by design
- DECIDED: runs.jsonl `repositoryPath` stays the original checkout, not the worktree — the log identifies the repo, the worktree path is derivable
- DECIDED: pipeline-start is tagged inside the worktree at the branch point; tags are repo-global so concurrent runs still conflict — unchanged from 0001, revisit only if concurrency is ever wanted
- DECIDED: cleanup stays manual (`git worktree remove` + branch delete) until usage shows what auto-cleanup should look like
- Verified 2026-07-13 (toy repo, $1.11 across two runs): full run created devpipe/0010 branch + worktree, all 8 checkpoint commits landed there, checkout HEAD/branch/files untouched, validate passed inside the worktree, spec numbering skipped past checkout specs (0009 → 0010); resume --from review printed "reused", read complexity.md from the worktree, and completed; run-log entries carry resumedFromNode correctly
- Verified 2026-07-13 (token-free, node against dist/worktree.js): worktree removed then re-added from the surviving branch with all spec artifacts intact; setupCommands run on creation and a failing command throws before any stage runs
