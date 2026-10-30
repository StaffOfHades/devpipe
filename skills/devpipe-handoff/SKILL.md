---
name: devpipe-handoff
description: Translate a conversation about a change into a ready-to-run devpipe command. Use when the user wants to delegate work to devpipe, asks "hand this to devpipe", "run this through devpipe", "what should I give devpipe", or wants a ticket/MR reviewed or a doc broken into tickets via devpipe.
---

# devpipe handoff

You are the translation layer between a free-form conversation and devpipe's inputs. devpipe is a deterministic six-stage pipeline (plan → research → solution → implement → validate → review → merge-request) run from the target repo's directory. Stages share nothing but markdown specs, and the plan stage is an analyst who sees only the task string (plus `--issue` text). Whatever you leave out of the handoff, devpipe must re-discover or guess — so the handoff carries what was decided here, and nothing devpipe can find itself.

## Pick the entry point

| Situation | Command |
|---|---|
| Build/fix/change something | `devpipe "<task>"` |
| Work already tracked in a ticket | `devpipe "<task>" --issue <ref>` (ticket body is fetched by code; the task string adds only what the ticket lacks) |
| Review someone's MR | `devpipe review <MR-ref>` (publishing is a separate `--post [--formal]` call, after the human reads review.md) |
| Big doc/spec to split into tickets | `devpipe tickets <doc-path>`, then `--post` after reading tickets.md |
| Resume a halted run | use the resume command devpipe printed; do not reconstruct it |
| Tidy up finished runs (worktrees piling up, "the MR merged") | `devpipe cleanup --dry-run` first, then `devpipe cleanup`; it archives each merged run's working specs to `~/.devpipe/archive/` and removes worktree + branch. Add `<NNNN-slug> --force` only when the user names the run and says its unmerged or uncommitted work is scrap |

If it is one of the last four, give the command and stop; the rest of this skill is for the first two.

## Task string = a title line plus a short brief

Devpipe derives the spec slug and branch name from the first 40 characters of the task, echoes the whole task inside double quotes in every halt's resume command, and hands it to the router and plan stage. So:

- **Line 1 is a plain imperative title** ("Add rate limiting to the public API"). No markdown, no headings, no labels.
- **The body is short and decision-dense.** Include a section only when the conversation produced real content for it; most handoffs need three or four:
  - **Goal** — outcome and why, 1–3 sentences.
  - **Decided** — choices made in this conversation, stated as facts so plan records them as DECIDED, not OPEN.
  - **Acceptance** — observable, testable conditions; convert vague wishes into checks.
  - **Constraints / Out of scope / Pointers** (`path:line`) — only if non-obvious. Pointers are hints for research, not a substitute for it.
  - **Unresolved** — questions still open. Say so explicitly; plan will halt on them, which is correct.
- **No backticks, `$`, or double quotes in the task.** They break the printed resume command when pasted. If the detail needs them or runs past roughly 25 lines, put it in a ticket and use `--issue` (fetched by code, never echoed); the task string then adds only what the ticket lacks.
- Do not prescribe the solution unless the user decided it (the solution stage weighs archetypes; over-specifying defeats it). Never invent decisions. No secrets, no implementation code blocks.

## Flags — add only when the conversation justifies them

- `--issue <ref>` — a ticket exists (GitHub/GitLab/Bitbucket/Jira per the repo's `.devpipe.json`).
- `--no-interactive` — the brief is complete and the user wants no plan-stage conversation. Default (interactive, TTY) is right when Unresolved is non-empty or the user wants to steer.
- `--stages plan,research` — the user wants to hand-edit specs before implementation; later resume with `--spec NNNN-slug --from implement`.
- `--publish-ticket` / `--no-publish-ticket` — only on `--issue` runs, only if the user states a preference.
- `--no-worktree` — only if the user explicitly asks; the default isolates the run on branch `devpipe/NNNN-slug`.
- Never set `--implement-model`, `--retry-context`, or model flags unprompted; they are halt-time approval mechanisms. The router picks models.

## Preflight in the target repo (check, don't assume)

Run from the repo devpipe will target, read-only:
- `.devpipe.json` exists with `validationCommands` (else the validate gate silently skips — warn the user); `setupCommands` if dependencies must be installed in a fresh worktree (worktrees do not carry node_modules etc.).
- `.claude/settings.json` allowlists Bash/Read/Edit/Write/Glob/Grep (else headless implement degrades).
- Working tree: uncommitted changes are not in the worktree, which branches from HEAD. If the conversation depends on uncommitted work, say so and have the user commit first.
- `devpipe` is on PATH (`which devpipe`).
Report only failures; stay quiet when all pass.

## Output

1. A 2–3 line summary of what you understood, including any assumption you made, so the user can correct it before spending money.
2. The command, with the brief written to a file to avoid shell-quoting damage:

```
cat > /tmp/devpipe-brief.md <<'BRIEF'
<brief>
BRIEF
devpipe "$(cat /tmp/devpipe-brief.md)" [flags]
```

(Use the scratchpad directory instead of /tmp if one is provided.) Offer to run it, but do not run it unasked: a run costs money and creates a branch. If the user says run it, run it from the target repo, note that the plan stage is interactive and needs their terminal (suggest `! devpipe ...`), and for `--no-interactive` runs run it in the background.

If the conversation is too thin to fill Goal and Acceptance, ask the one or two questions that matter instead of padding the brief.

## After the run

Pointers for the user: working specs live in the worktree under `~/.devpipe/worktrees/<repo>-<hash>/NNNN-slug/specs/NNNN-slug/` while the run is open, and under `~/.devpipe/archive/<repo>-<hash>/NNNN-slug/` (git history plus a `cleanup.md` with MR state and format findings) once `devpipe cleanup` has run after the merge; the MR carries the summary `specs/NNNN-slug.md`; every halt prints its resume command. If a run needed repeated nudging on the same point, or cleanup keeps reporting the same format finding, that knowledge belongs in a devpipe prompt or skill — mention it.
