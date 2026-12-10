# Ticket #14 — Keep a history of calculations

Tracker: github
URL: https://github.com/example/calculator/issues/14

Hi all! Following up on the chat from last week's sync, I'd like the calculator to remember what it computed, so a user can look back at earlier results without redoing them.

Rough idea:
- Every call to add, subtract, multiply, divide and power appends an entry: the operation name, its operands and its result.
- A new exported function, history(), returns the entries newest first.
- We keep the last 100 entries and drop older ones.
- Failed operations (divide by zero, a non-integer exponent) are not recorded.

I'm not attached to the details, happy to be talked out of any of it. Thanks in advance for looking at this!

## Linked tickets

- blocked by: #9 — Unify calculator error handling — https://github.com/example/calculator/issues/9

## Remote links

- https://example.com/wiki/calculator-roadmap

## Comments

**ana** — 2026-11-02T09:12:00Z

Thanks for writing this up! +1 from me, this has come up a few times in support. One thing: 100 entries feels like a lot for a library this small. Could we start smaller?

**ben** — 2026-11-03T14:40:00Z

Agree with ana. Also, I looked at how the CLI wrapper uses this: it would want the history to be on disk, not only in memory, so it can show it on the next invocation. Writing it to a file next to the package seems fine to me.

**cleo** — 2026-11-04T11:05:00Z

Sounds good. Just to confirm what we agreed in the thread above and on the call:

- Keep the last 20 entries, not 100. The limit is configurable through the CALC_HISTORY_LIMIT environment variable, defaulting to 20.
- Persist the entries to history.json in the working directory, rewritten after every operation.
- Failed operations are recorded too after all, with the error code instead of a result — support asked for this.

Still open: should the history survive a process restart when history.json is corrupt or unreadable, or should we start empty and warn? I don't have a strong opinion yet.

**ana** — 2026-11-04T16:30:00Z

Lgtm, thanks cleo! 🎉

**ben** — 2026-11-05T08:01:00Z

👍 nothing to add, looks good to me.
