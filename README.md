# devpipe — spec-driven agent pipeline on the Claude Agent SDK

A deterministic five-stage pipeline where orchestration is plain TypeScript and every stage is a narrowly scoped agent. Specs on disk are the shared memory between stages — no stage ever receives another stage's transcript.

## The design in one paragraph

`runPipeline` walks a fixed stage list: plan → research → implement → review → merge-request. Each stage is an independent `query()` call with its own system prompt, model, tool allowlist, and (at most one) MCP server, so no stage pays context tax for tools it doesn't use. Stages communicate exclusively through markdown files in `specs/NNNN-slug/` — the requirements doc feeds research, both feed implementation, and the reviewer's `VERDICT:` line gates the MR stage. A `PostToolUse` hook commits after every file write (the Aider habit), giving a full git audit trail, and each stage reports its cost, turns, and duration so you have per-role token economics from day one.

## Stage scoping

| Stage | Model | Tools | MCP |
|---|---|---|---|
| plan | Sonnet | Read, Glob, Grep, Write | — |
| research | Sonnet | Read, Glob, Grep, Bash, Write | claude-context |
| implement | Opus | Read, Glob, Grep, Edit, Write, Bash | — |
| review | Opus | Read, Glob, Grep, Bash, Write | — |
| merge-request | Haiku | Read, Bash | GitLab |

The reviewer has no Edit tool — it reports, it doesn't fix. The MR author reads spec documents, never the diff, which is why Haiku suffices.

## Setup

```bash
npm install && npm run build
export ANTHROPIC_API_KEY=...
```

Search CLIs used by the research stage (via the code-search skill):

```bash
brew install ripgrep ast-grep universal-ctags
```

Semantic search (optional; the pipeline degrades gracefully to rg/ast-grep without it):

```bash
docker run -d --name milvus -p 19530:19530 milvusdb/milvus:latest standalone
ollama pull nomic-embed-text
export EMBEDDING_PROVIDER=Ollama MILVUS_ADDRESS=http://localhost:19530
```

Check the claude-context docs for the current embedding env var names for the Ollama provider.

## Usage

```bash
cd ~/code/your-repo
devpipe "add rate limiting to the session refresh endpoint"
devpipe "..." --stages plan,research        # spec-only run, review before implementing
devpipe "..." --stages implement,review     # resume after editing the spec yourself
```

The `--stages` flag is the human checkpoint: run plan+research, read and correct the spec, then let implementation proceed from your amended document.

## Where to take it next

1. **Iterate the prompts, not the code.** The system prompts in `stages.ts` are the asset you'll refine for months. Consider moving them to `prompts/*.md` files so they're diffable and portable.
2. **Review loop.** On REQUEST_CHANGES, feed `review.md` back into a re-run of the implement stage instead of halting.
3. **Ticket ingestion.** Add a stage zero that pulls a GitLab issue via MCP and turns it into the task description.
4. **Eval harness.** Keep ten real tasks in `evals/` and re-run them when you change a prompt or model assignment; compare cost and verdict outcomes.
5. **Sandboxing.** Run the implement stage in a git worktree (`git worktree add`) so a bad run never touches your working tree.

## Portability posture

Everything durable is vendor-neutral: specs are markdown, skills are SKILL.md files, search is CLI tools, MCP is an open standard. The only Anthropic-specific code is `pipeline.ts`'s use of `query()` — a few hundred lines of glue that could be rewritten against another harness in a weekend without touching your refined prompts, skills, or specs.
