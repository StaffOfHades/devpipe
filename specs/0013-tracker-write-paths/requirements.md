# Requirements — tracker write paths

Goal: devpipe can write to the ticket tracker, not just read from it — a
ticket-breakdown entry turns a doc into created, linked tickets, and pipeline
runs started from a ticket leave a note and a state transition behind. A
tracker abstraction separates "where tickets live" (GitHub Issues / GitLab /
Jira) from "where code lives" (forge), since they differ at real employers.

## Acceptance criteria

- AC-1: `src/tracker.ts` owns ticket read/write behind one interface: fetch,
  create, comment, transition, link. Detection: `.devpipe.json` `"tracker"`
  key (string or object with type + settings), else the tracker defaults to
  the detected forge's native issues. All access via CLI/REST ladder (gh /
  glab / Bitbucket curl / Jira curl with env credentials), no MCP.
- AC-2: `--issue <ref>` resolves through the tracker, not the forge, so a
  Jira ticket can drive a run on a GitHub repo. Existing forge-issue behavior
  is the default-tracker case and stays verified.
- AC-3: `devpipe tickets <doc-path>` is a new entry: a breakdown stage reads
  the doc (plus repo context), and writes `tickets.md` next to it — one
  section per proposed ticket with title, body, and optional parent/relates
  references. Interactive by default in a TTY (present breakdown, iterate,
  approve), headless writes the proposal and exits. The stage never touches
  the tracker.
- AC-4: `devpipe tickets <doc-path> --post` is the separate publish step:
  deterministic code parses tickets.md, creates the tickets, resolves
  parent/relates links, and appends a created-reference line under each
  section. Sections already bearing a created-reference are skipped, making
  re-post idempotent. Mirrors the specs/0012 two-step human-mediated rule.
- AC-5: when a pipeline run was started with `--issue`, the merge-request
  stage also writes `ticket-note.md`: a high-level summary of what landed
  plus any issues surfaced in review — nothing else from the transcript.
- AC-6: after the merge-request stage completes on an `--issue` run,
  deterministic code posts ticket-note.md (plus the MR link) as a ticket
  comment and applies the configured state transition. Behavior per OPEN-1.
- AC-7: state transitions come from `.devpipe.json` tracker config (e.g. an
  onMergeRequestOpened transition name); unconfigured means no transition is
  attempted. GitHub/GitLab/Bitbucket issues have no in-review state — note
  only, closing stays with the forge's closes-on-merge linkage.
- AC-8: Jira support is REST via curl with JIRA_BASE_URL, JIRA_EMAIL,
  JIRA_API_TOKEN env vars and a project key in tracker config; create uses a
  configurable issue type, transition resolves the name via the transitions
  endpoint. Verification level per OPEN-2.
- AC-9: breakdown-stage prompt lives in `prompts/tickets.md`; stage tools are
  Read, Glob, Grep, Write; router rates the doc, plan-row models.
- AC-10: verified live on GitHub Issues (this machine): breakdown of a real
  doc into ≥2 tickets with one parent/relates link, idempotent re-post, and
  an `--issue` pipeline run leaving note (+ no transition) on its ticket.

## Constraints

- The agent never writes to the tracker; every tracker write is deterministic
  code parsing an artifact a human could have edited first.
- No new gate-marker types; tickets.md section format is an artifact format
  documented in the spec-authoring skill, kept minimal (title, body, parent,
  relates).
- Forge module keeps MR concerns; tracker module owns tickets; `.devpipe.json`
  stays the single config surface.
- Run log gains entries for tickets runs (manualStages-style, like review).

## Out of scope (v1)

- Ticket editing/re-sync after creation (breakdown drift is manual).
- Epic/milestone/sprint management; estimates; assignees.
- Doc authoring itself (specs/0014) and workflow naming (specs/0015).
- Bidirectional status sync (tracker → devpipe).

## Open questions

OPEN-1: End-of-pipeline ticket write — automatic, or human-mediated step?
DECIDED: one pipeline, one deterministic terminal node; the default lives in
`.devpipe.json` tracker config (publishOnMergeRequest), per-run flags
`--publish-ticket` / `--no-publish-ticket` override, and the unconfigured
default is manual — the run ends printing the exact one-shot publish command
(`devpipe ticket-note <ref> --spec <NNNN-slug>`). No second pipeline name:
workflow names distinguish stage shape, not one node's gating.

OPEN-2: Jira in v1?
DECIDED: code-complete untested — full REST (API v2 for plain-text bodies)
behind JIRA_BASE_URL / JIRA_EMAIL / JIRA_API_TOKEN env vars plus projectKey,
issueType, and transitions in tracker config; same verification status as
glab/Bitbucket until pointed at a real instance.

OPEN-3: Ticket-note authorship?
DECIDED: the merge-request stage (haiku) writes ticket-note.md for ticket
watchers when issue.md exists; deterministic code appends the MR link when
publishing. Costs cents, reads like a ticket update.
