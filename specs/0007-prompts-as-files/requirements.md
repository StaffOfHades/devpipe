# 0007 — Stage system prompts as markdown files

## Goal

Stage system prompts move from `src/stages.ts` string literals to `prompts/<stage>.md`
files: diffable in review, portable across harnesses (design principle 5), and
refinable without touching orchestration code.

## Acceptance criteria

- AC-1: `prompts/` holds one markdown file per agent stage (plan, research,
  web-research, implement, review, merge-request) plus `router.md`; the file content
  is the system prompt, no frontmatter or templating.
- AC-2: prompt text is byte-preserving modulo line wrapping — no wording changes in
  this refactor.
- AC-3: prompts resolve relative to the devpipe installation (`import.meta.url`),
  not the target repo or process cwd — runs from any directory load them.
- AC-4: a missing prompt file fails immediately at import with the file path in the
  error, not mid-run.
- AC-5: prompt-refinement diffs touch only `prompts/*.md`.

## Constraints

- Prompt builders (buildPrompt/buildRetryPrompt/buildInteractivePrompt) stay in
  TypeScript — they interpolate spec paths per run and are orchestration, not prose.
- Loading is synchronous at module import; no caching layer, no hot reload.
- No new dependencies.

## Out of scope

- Templating/placeholders in prompt files.
- Per-target-repo prompt overrides — prompts are devpipe assets; target repos
  customize via their own skills and `.claude/settings.json`.
- Moving prompt-builder strings to files — revisit if builder wording starts
  changing more often than builder shape.
