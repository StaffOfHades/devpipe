---
okf_version: "0.2"
---
# Specs

One summary per shipped change, written by devpipe's merge-request stage; the working spec folders never leave their run worktree.

- [Spec format drift fixed at the source](./0020-stop-spec-format-drift-every-spec-writin.md) — Spec-writing stages name the spec-authoring skill, implementation notes become a bounded decision log, and a print-only format lint reports drift at the stage that caused it.
- [Deterministic eval routing and router evals](./0021-make-eval-routing-deterministic-and-test.md) — Stage evals pin their complexity tier and never call the router; router evals score the tier the router picks, so an eval failure points at one cause.
