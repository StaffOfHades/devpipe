# Calculator history — design note

## Goal

The calculator remembers the operations it ran, so a caller can list the latest results and
run one of them again. Today src/calculator.js exports five pure functions and keeps nothing.

## Work

History store. A new module records every call of add, subtract, multiply, divide and power:
the operation name, its operands and its result. It keeps the latest 50 entries and drops the
oldest; history() returns them newest first. Nothing below can start before this exists.

Failed operations. Once the store exists, a call that throws (divide by zero, a non-integer
exponent) is recorded too, with the error message in place of a result. Part of the history
store work, deliverable on its own after it.

Replay. Once the store exists, replay(entryIndex) runs a recorded entry again with the same
operands and records the new result as a new entry. Part of the history store work,
deliverable on its own after it.

## Related work

Issue #42, "Persist calculator settings to disk", is adding a JSON file writer. Saving the
history to disk is not part of this note, but the store's entries stay JSON-serializable so
#42's writer can take them later.

## Out of scope

Persistence, undo, any user interface.
