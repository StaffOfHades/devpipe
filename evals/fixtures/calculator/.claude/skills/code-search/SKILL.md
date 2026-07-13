---
name: code-search
description: Search strategy for codebase investigation. Use whenever locating symbols, patterns, usages, or conceptually related code. Defines the escalation ladder from ripgrep to ast-grep to semantic search.
---

# Code Search Strategy

Escalate through tiers. Never start at a higher tier than the question requires.

## Tier 1 — ripgrep (default)

Known strings, identifiers, error messages, config keys.

```bash
rg -n "createUserSession" --type ts
rg -n "TODO|FIXME" -g '!node_modules'
rg -ln "import .* from ['\"]@internal/auth" 
```

## Tier 2 — ast-grep (structural)

Pattern is structural, not textual: call shapes, missing awaits, hook misuse.

```bash
sg run -p 'useEffect($CB)' -l ts
sg run -p 'async function $F($$$) { $$$ }' -l ts --json
sg scan --rule .claude/ast-rules/no-floating-promise.yml
```

## Tier 3 — ctags (symbol index)

Symbol definitions and kinds across the repo when grep is too noisy.

```bash
ctags -R --languages=typescript,go --output-format=json -f - src/ | jq 'select(.name=="SessionStore")'
```

## Tier 4 — semantic search (claude-context MCP)

Only when the question is conceptual ("where do we handle retry backoff?") or Tiers 1–3 failed. Check index status before trusting results; results may be stale after branch switches.

## Rules

1. Report findings as `path:line` references plus one-line descriptions, never full file dumps.
2. Cap any single search result set at 30 lines of output in your response.
3. If two tiers disagree, trust the lower tier (it reads the working tree directly).
