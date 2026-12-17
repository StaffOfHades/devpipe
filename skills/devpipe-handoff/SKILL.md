---
name: devpipe-handoff
description: Translate a conversation about a change into a ready-to-run devpipe command. Use when the user wants to delegate work to devpipe, asks "hand this to devpipe", "run this through devpipe", "what should I give devpipe", wants a brief filed as a ticket for devpipe to run, or wants a ticket/MR reviewed or a doc broken into tickets via devpipe.
---

# devpipe handoff

You are the translation layer between a free-form conversation and devpipe's inputs. devpipe is a deterministic seven-stage pipeline (plan → research → solution → tdd → implement → review → merge-request, with a code-run validate gate after implement) run from the target repo's directory. Stages share nothing but markdown specs, and the plan stage is an analyst who sees only the task string (plus `--issue` text). Whatever you leave out of the handoff, devpipe must re-discover or guess — so the handoff carries what was decided here, and nothing devpipe can find itself.

## Pick the entry point

| Situation | Command |
|---|---|
| Build/fix/change something | `devpipe "<task>"` |
| Work already tracked in a ticket | `devpipe --issue <ref>` — the ticket is fetched by code and is the task. Add a task string (`devpipe "<extra>" --issue <ref>`) only for what the ticket lacks |
| The user wants the brief kept as a ticket | write the ticket first (see "Ticket output"), then `devpipe --issue <ref>` |
| Review someone's MR | `devpipe review <MR-ref>` (publishing is a separate `--post [--formal]` call, after the human reads review.md) |
| Big doc/spec to split into tickets | `devpipe tickets <doc-path>`, then `--post` after reading tickets.md |
| Resume a halted run | use the resume command devpipe printed; do not reconstruct it |
| The user hit friction in devpipe itself (a gate, a missing tool, a confusing prompt) | `devpipe observe "<one line>"`, adding `--spec NNNN-slug` when it belongs to a run; `devpipe observe --list` shows what is unfiled, `--filed <id> <issue-ref>` marks one after the user files it |
| Tidy up finished runs (worktrees piling up, "the MR merged") | `devpipe cleanup --dry-run` first, then `devpipe cleanup`; it archives each merged run's working specs to `~/.devpipe/archive/` and removes worktree + branch. Merge a run's MR without `gh pr merge --delete-branch` (or any local branch delete): gh removes the run worktree with the branch, and the archive then holds only the draft copied at publish — later spec edits and `cleanup.md` are lost. Add `<NNNN-slug> --force` only when the user names the run and says its unmerged or uncommitted work is scrap; a run kept as `no spec folder (run never started)` failed at start-up and holds no specs, so `--force` on it loses only what its worktree holds |

If it is one of the last five, give the command and stop; the rest of this skill is for the first three.

## The brief = a title line plus a short body

The brief is the same whether it travels as a task string (the default) or as a ticket. Devpipe derives the spec slug and branch name from the first 40 characters of the task (or the ticket title), records the task once in the spec folder, and hands it to the router and plan stage. So:

- **Line 1 is a plain imperative title** ("Add rate limiting to the public API"). No markdown, no headings, no labels.
- **The body is short and decision-dense.** Include a section only when the conversation produced real content for it; most handoffs need three or four:
  - **Goal** — outcome and why, 1–3 sentences.
  - **Decided** — choices made in this conversation, stated as facts so plan records them as DECIDED, not OPEN.
  - **Acceptance** — observable, testable conditions; convert vague wishes into checks.
  - **Constraints / Out of scope / Pointers** (`path:line`) — only if non-obvious. Pointers are hints for research, not a substitute for it.
  - **Unresolved** — questions still open. Say so explicitly; plan will halt on them, which is correct.
- **Keep a task string under roughly 25 lines.** Past that, or when the detail should outlive the run, offer the ticket form instead. Markdown, backticks and quotes are fine in the body — the brief always travels through a file, never through shell quoting, and resume commands carry no task text.
- Do not prescribe the solution unless the user decided it (the solution stage weighs archetypes; over-specifying defeats it). Never invent decisions. No secrets, no implementation code blocks.

## Ticket output (opt-in, never the default)

Not every run has or needs a ticket. Write one only when the user asks, when the brief outgrows a task string, or when the user confirms after you offer — offer once if the repo plans its work in tracker issues (a spec issue template under `.github/ISSUE_TEMPLATE/`, a roadmap that points at the tracker).

1. Write the brief as a one-section proposal file named `tickets.md` in a fresh folder (scratchpad if provided): a `## TICKET: <title>` line, then the body. Use the repo's spec issue template headings when it has one (Goal, Acceptance criteria, Constraints, Out of scope, Open questions); otherwise the brief's own sections. No body line may start with `PARENT:`, `RELATES:` or `CREATED:` unless you mean the tracker link.
2. Show the user the title and body. Creating a ticket is an outward write: post only after they approve.
3. From the target repo, run `devpipe tickets <that-folder>/brief.md --post`. Only `tickets.md` beside that path is read; code creates the ticket through the repo's tracker (GitHub, GitLab, Bitbucket or Jira per `.devpipe.json`) and writes a `CREATED: <ref> <url>` line back into `tickets.md`.
4. Read the reference from that line and hand off `devpipe --issue <ref>`.

A ticket that already exists is never rewritten by you: pass what it lacks as the task string, or ask the user to edit the ticket.

## Flags — add only when the conversation justifies them

- `--issue <ref>` — a ticket exists (GitHub/GitLab/Bitbucket/Jira per the repo's `.devpipe.json`).
- `--no-interactive` — the brief is complete and the user wants no plan-stage conversation. Default (interactive, TTY) is right when Unresolved is non-empty or the user wants to steer.
- `--stages plan,research` — the user wants to hand-edit specs before implementation; later resume with `--spec NNNN-slug --from implement`.
- `--publish-ticket` / `--no-publish-ticket` — only on `--issue` runs, only if the user states a preference.
- `--no-worktree` — only if the user explicitly asks; the default isolates the run on branch `devpipe/NNNN-slug`.
- Never set `--implement-model`, `--retry-context`, `--route-tier`, or model flags unprompted; they are halt-time approval mechanisms. The router picks models.

## Preflight in the target repo (check, don't assume)

Run from the repo devpipe will target, read-only:
- `.devpipe.json` exists with `validationCommands` (else the validate gate silently skips — warn the user); `setupCommands` if dependencies must be installed in a fresh worktree (worktrees do not carry node_modules etc.).
- `.claude/settings.json` allowlists Bash/Read/Edit/Write/Glob/Grep (else headless implement degrades).
- Working tree: uncommitted changes are not in the worktree, which branches from HEAD. If the conversation depends on uncommitted work, say so and have the user commit first.
- `devpipe` is on PATH (`which devpipe`).
Report only failures; stay quiet when all pass.

## Output

1. A 2–3 line summary of what you understood, including any assumption you made, so the user can correct it before spending money.
2. The command. For a ticket handoff it is `devpipe --issue <ref>` plus flags. For a task string, the brief is written to a file to avoid shell-quoting damage:

```
cat > /tmp/devpipe-brief.md <<'BRIEF'
<brief>
BRIEF
devpipe "$(cat /tmp/devpipe-brief.md)" [flags]
```

(Use the scratchpad directory instead of /tmp if one is provided.) Offer to run it, but do not run it unasked: a run costs money and creates a branch. If the user says run it, run it from the target repo, note that the plan stage is interactive and needs their terminal (suggest `! devpipe ...`), and for `--no-interactive` runs run it in the background.

If the conversation is too thin to fill Goal and Acceptance, ask the one or two questions that matter instead of padding the brief.

## After the run

Pointers for the user: working specs live in the worktree under `~/.devpipe/worktrees/<repo>-<hash>/NNNN-slug/specs/NNNN-slug/` while the run is open, and under `~/.devpipe/archive/<repo>-<hash>/NNNN-slug/` as a draft from publish, made final (git history plus a `cleanup.md` with MR state and format findings) once `devpipe cleanup` has run after the merge; the MR carries the summary `specs/NNNN-slug.md`, which names the ticket on `--issue` runs; every halt prints its resume command (`devpipe [flags] --spec NNNN-slug --from <node>`, no task text). On an `--issue` run the ticket note is posted only if the repo configures it or `--publish-ticket` was passed; otherwise the run prints a one-shot `devpipe ticket-note` command. Stages record devpipe friction in the spec folder's `observations.md`, harvested into `~/.devpipe/observations.jsonl`; `devpipe observe --list` shows the unfiled ones. If a run needed repeated nudging on the same point, or cleanup keeps reporting the same format finding, that knowledge belongs in a devpipe prompt or skill — mention it.
