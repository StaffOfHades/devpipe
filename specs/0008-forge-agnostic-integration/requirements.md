# 0008 — Forge-agnostic issue intake and merge requests

## Goal

devpipe works the same against GitHub, GitLab, and Bitbucket: stage zero pulls an
issue into the task description (`--issue <ref>`), and the merge-request stage opens
the MR/PR with the matching tool. No forge-specific MCP servers.

## Acceptance criteria

- AC-1: forge detection is code: `.devpipe.json` `"forge"` key wins (self-hosted
  instances), else the origin remote URL host (github/gitlab/bitbucket substring).
- AC-2: `devpipe --issue <ref> [extra instructions]` fetches the issue (gh /
  glab / Bitbucket REST via curl), writes `issue.md` (reference, URL, title, body)
  into the spec directory, and derives the task description from the title; extra
  CLI text is appended as additional instructions.
- AC-3: issue fetch is deterministic code, not an agent stage — zero tokens, and a
  fetch failure aborts before the router runs.
- AC-4: the merge-request stage carries no MCP server; it detects the forge itself
  via Bash and uses `gh pr create` / `glab mr create` / Bitbucket REST, referencing
  issue.md so the issue closes on merge; no remote or no auth still produces
  merge-request.md with the push reported as skipped.
- AC-5: auth is the CLI's own (gh/glab login) or `BITBUCKET_USERNAME` +
  `BITBUCKET_APP_PASSWORD` for curl; devpipe stores no credentials.

## Constraints

- No new npm dependencies; forge CLIs and curl are ambient like ripgrep is for search.
- `runPipeline`'s trailing positional flags collapse into a `RunPipelineOptions`
  object while adding `issueMarkdown` — seven positionals is past the limit.
- `--issue` applies to new runs only; resumes read the already-written issue.md.

## Out of scope

- Jira or other non-forge trackers.
- Posting review comments or MR discussion back to the forge.
- Forge webhooks / polling for new issues.

## Open questions

OPEN: Keep the GitLab MCP for the merge-request stage alongside the CLI path?
DECIDED: no — one path per behavior. The MCP was never verified, costs tool-schema
tokens on every merge-request turn, and is the only per-forge asset; the CLI ladder
(gh / glab / curl) mirrors the code-search ladder philosophy and makes the stage
forge-neutral for free.
