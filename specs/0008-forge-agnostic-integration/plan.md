# Plan — forge-agnostic issue intake and merge requests

Running decision log, implementation 2026-07-13.

- DECIDED: issue intake is plain code in src/forge.ts + index.ts, not an agent stage — fetching one issue is deterministic data movement (Kiro learning 3: mechanical work is code, not model tokens); a fetch failure aborts before the router spends anything
- DECIDED: forge detection order is .devpipe.json "forge" key, then origin remote host substring (github/gitlab/bitbucket) — the config key exists solely for self-hosted instances whose hostname names no forge
- DECIDED: host extracted from the remote URL before matching (scheme/user stripped, path excluded) — a path like /gitlab-mirror/ must not misclassify the forge
- DECIDED: the GitLab MCP is gone; merge-request uses the forge CLI ladder via Bash (gh pr create / glab mr create / Bitbucket REST via curl) — one path per behavior, no per-turn tool-schema cost, and the MCP was never verified anyway
- DECIDED: the merge-request agent detects the forge itself from the remote — stage-internal behavior, not orchestration, so it needs no plumbing from pipeline.ts; the prompt carries the full CLI mapping
- DECIDED: auth is the CLI's own login state, or BITBUCKET_USERNAME/BITBUCKET_APP_PASSWORD for curl; devpipe never stores credentials, and the prompt forbids retrying on auth failure
- DECIDED: --issue writes issue.md into the spec directory and derives the task description from the issue title, pointing at issue.md for the full text; extra CLI text appends as additional instructions; resumes ignore --issue (issue.md already sits in the spec)
- DECIDED: runPipeline's five trailing positionals collapsed into RunPipelineOptions while adding issueMarkdown — seven positional parameters was past the readability limit
- Verified 2026-07-13 (token-free): detection matrix passes for https/ssh/scp remote forms across all three forges, self-hosted gitlab hostname, unknown host → undefined, .devpipe.json override, and no-remote; live gh fetch against github.com/cli/cli returned a real issue and rendered issue.md correctly
- UNVERIFIED: glab fetch (`glab issue view --output json` — glab not installed here) and Bitbucket REST fetch (no Bitbucket credentials); both are single execFileSync calls shaped like the verified gh path
- Verified 2026-07-13 (toy repo, remote-less worktree, two haiku runs $0.10): first run wrote merge-request.md but put the skip report in its discarded chat output — prompt refined to require the skip note at the top of the file ("your chat output is discarded; anything worth recording goes in the file"); rerun leads the file with the skip warning and the reason. First prompt refinement made through prompts/merge-request.md alone, no code touched
