---
type: feature-summary
title: Lint and format with Biome
description: "Biome checks lint rules, format and import order over src/, test/ and scripts/; npm run lint is a CI step, npm run format writes the fixes, and the three folders are reformatted once at 140 columns."
tags: [tooling, lint, format, ci]
generated:
  by: claude-code
  at: "2027-01-01T00:00:00.000Z"
sources:
  - "https://github.com/StaffOfHades/devpipe/issues/94"
  - "https://github.com/StaffOfHades/devpipe/pull/96"
---

# Lint and format with Biome

## Goal

Owner, 2026-12-31: add linting and formatting; ESLint with Prettier was the guess, open to whatever replaced them.

## Decisions

DECIDED: Biome, one exact-pinned dev dependency with no transitive packages, does lint, format and import order from one config. ESLint 10 with typescript-eslint and Prettier is three tools and about a hundred packages; oxlint needs oxfmt beside it, still 0.x.
DECIDED: scope is `src/`, `test/` and `scripts/`. Markdown, JSON, prompts, skills and eval fixtures stay as written — prompt text is behavior, fixtures are eval input.
DECIDED: line width 140, spaces, double quotes — the owner's choice from a measurement on the tree. Lines added and removed: 11600 and 3100 at 100, 5900 and 1800 at 120, 2800 and 1300 at 140, 1600 and 1700 at 160; from 160 up the formatter joins hand-wrapped code.
DECIDED: the recommended rule preset, three rules off — `noControlCharactersInRegex` (ANSI stripping is the point of those patterns), `noAssignInExpressions` (`??=` initialisation on a read is an idiom here), `useTemplate` (concatenation is a style choice).
DECIDED: `npm run lint` is `biome ci --error-on-warnings` — writes nothing; `npm run format` is `biome check --write --error-on-warnings`, so its exit code agrees with lint's: a finding with no safe fix (an unused import) fails both. CI runs lint first. Warnings fail: unused imports, variables and parameters are warnings in the recommended preset, and `biome ci` alone exits 0 on them.
DECIDED: `npm run lint` is not one of `.devpipe.json` `validationCommands` (review of #96, 2027-01-01). The tdd red check at implement's entry runs every validation command: tdd's test files are not formatter output and its Bash-made changes are set aside, so the marked run would halt; at 140 columns Biome moves a long declaration's `{ todo: true }` off the declaration line, where the marker parser does not count it; and the unmarked rerun would read a format failure as red. Lint joins the gate with #95.
DECIDED: until #95, implement formats only the files it changed and leaves a tdd-written test file as written (AGENTS.md). Implement's and review's prompts allow a change to such a file only for a wrong test, with a DECIDED line saying why; a "reformatted only" line would read as a finding, and teaching both prompts the case is a behavior change that needs an eval. Accepted limit: a run with a tdd stage can open a merge request that fails CI lint on tdd's test files, formatted by hand before merging (`docs/open-items.md`).
DECIDED: `.githooks/pre-commit`, opt-in by copy like post-merge, refuses a commit whose staged files fail the check. No husky or lefthook: both run hook definitions from the checked-out tree, which the post-merge hook already rules out, and a shell file needs no dependency.
DECIDED: the hook checks and never rewrites — a formatting hook restages whole files, unstaged hunks included. Biome reads staged files from disk, so a staged file with unstaged changes is refused: what is checked is what is committed.
DECIDED: the hook does not cover devpipe runs. Checkpoint commits pass `--no-verify` so a target repository's hooks cannot break the audit trail; for a run's change CI is the check until #95.
DECIDED: the reformat is its own commit, listed in `.git-blame-ignore-revs`.

## Behavior that shifted

- `devpipe tickets`: a tickets definition without an interactive prompt builder falls back to the headless prompt, as the pipeline's stage prompt does; it was a non-null assertion.
- Nothing else: the other hand edits are an unused import and parameter, an optional chain, three `forEach` calls as `for…of`, two `forEach` bodies braced, and `NoHaltFields` as `Record<never, never>`.

## What changed

- `biome.json` — new.
- `package.json`, `package-lock.json` — `@biomejs/biome`, the `lint` and `format` scripts.
- `.github/workflows/test.yml` — the lint step.
- `.githooks/pre-commit`, `.git-blame-ignore-revs` — new.
- `src/`, `test/`, `scripts/` — 131 files reformatted, imports sorted.
- `AGENTS.md`, `README.md`, `docs/open-items.md` — the file map line, the two commands, the limit inside a run.

## Verification

- 2027-01-01, by hand: the pre-commit hook passes a clean staged set, refuses a staged, badly formatted file, a staged file carrying only a warning, and an unformatted staged blob whose working copy was formatted.
- 2027-01-01, live: the CI lint step passed on pull request #96.
- 2027-01-01, unit: `npm run lint` clean over 146 files; `npm run test:coverage` green, 586 tests, after the reformat and the hand edits.

## Untested

- 2027-01-01: no devpipe run has been made on the reformatted tree.
