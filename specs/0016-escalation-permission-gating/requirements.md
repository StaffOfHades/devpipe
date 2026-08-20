# 0016 — Escalation permission gating

Retroactive spec (work landed 2026-08-20, commits f5a1851 / b6b260d / 32dd8ac)
recording the decisions behind gating model escalation. Supersedes the
unconditional ladder climb decided in specs/0002.

## Goal

Escalation on failed gates (specs/0002) spends more money without asking. Cap
what escalates automatically, make expensive crossings a human decision, and
make declining an escalation as usable as approving it.

## Decisions

DECIDED: fable (claude-fable-5) is the ladder's top rung, reachable only by
human-approved escalation — never a routed default — because it draws from
usage credits and Opus already covers routed needs. Enforced by a unit test
asserting no (stage × tier) cell routes to it (test/router.test.mjs).

DECIDED: auto-escalation is capped at one rung above the run's starting
implement model — a run that begins on haiku has no business reaching fable
through retries alone; each further rung is a human call. Supersedes 0002's
unconditional climb. src/router.ts:79 (resolveEscalationStep).

DECIDED: no step ever enters fable automatically, even when it is the first
rung above the start (the opus-start case) — the credit-spending crossing is
always explicit.

DECIDED: the permission mechanism is the existing halt/resume loop, not an
interactive prompt — the run halts and the printed resume command carries
--implement-model <next> as the approval; consistent with OPEN-gate halts and
works headless. src/pipeline.ts:374.

DECIDED: --implement-model doubles as a direct override; an overridden model
is the human-chosen baseline and gets zero automatic rungs — the human took
manual control, so every further step asks again.

DECIDED: policy is hardcoded, not .devpipe.json config — no config knob until
a real need appears (owner preference: minimal surface).

DECIDED: declining is first-class via --retry-context <spec-file> (requires
--from implement): the resumed implement uses the retry prompt pointing at the
halt's failure report instead of re-implementing blind. Implement-feedback
halts print the flag in their resume command. src/index.ts:95,
src/pipeline.ts:433,557.

DECIDED: the validation-cap halt rewrites validation.md with the final
attempt's report before halting — the file otherwise holds the previous
report, which the last implement already addressed, so a --retry-context
resume would feed the model stale failures. src/pipeline.ts:419.

DECIDED: flags that must survive a halt/resume cycle (--issue,
--implement-model) are threaded into every subsequent halt's printed resume
command; --retry-context is not persisted — it is consumed by the first
implement run after resume. src/pipeline.ts:331.

## Acceptance criteria

- AC-1: first rung above the starting model escalates automatically; second
  rung returns approval-required. (unit: test/router.test.mjs)
- AC-2: a step into fable returns approval-required regardless of distance
  from start. (unit)
- AC-3: ladder top and off-ladder current models return at-top — the retry
  proceeds on the same model, still bounded by retry caps. (unit)
- AC-4: an off-ladder starting model gets no automatic rungs. (unit)
- AC-5: the approval halt resumes at implement; resuming as printed runs the
  next model with the failure report; dropping --implement-model falls back
  to the routed model.
- AC-6: --retry-context with a file absent from the spec directory fails
  fast; using it without --from implement is rejected at the CLI.

## Out of scope

- Escalating stages other than implement (review/plan escalate only via the
  complexity tier).
- Per-repo policy config, budget caps, or cost-based gating.
- Interactive (in-terminal) approval — the halt/resume loop is the prompt.

## Verification status

Unit-tested only (39-test suite, all passing). The approval halt,
--implement-model resume, and --retry-context threading have not fired in a
live run — same status class as retry-cap exhaustion (see CLAUDE.md known
issues). A seeded failing validation on a scratch repo would exercise the
full halt → decline/approve → resume loop.
