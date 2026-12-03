# Crash Recovery

Nuvyn uses durable journals and state-machine recovery for mutations that span more than one filesystem or metadata step.

## Covered operations

Recovery support includes atomic text writes, document lifecycle transactions, folder moves, metadata identity changes, and link-reference rewrites. The exact journal format is internal and may evolve; operators should not edit journal files manually.

## Startup sequence

```mermaid
flowchart TD
  Start["Server process starts"] --> Paths["Resolve vault and data paths"]
  Paths --> Recover["Inspect durable transaction records"]
  Recover --> Validate["Validate path and ownership evidence"]
  Validate -->|safe to finish| Replay["Replay commit"]
  Validate -->|safe to undo| Rollback["Roll back prepared work"]
  Validate -->|ambiguous| Stop["Fail closed"]
  Replay --> Serve["Accept requests"]
  Rollback --> Serve
```

Normal API service begins only after recovery has dealt with eligible records. Recovery checks source identity and journal ownership so stale or tampered records cannot blindly mutate unrelated paths.

## Guarantees and limits

The goal is an all-old or all-new durable state for coordinated operations, including process termination at tested fault points. Nuvyn cannot protect against storage hardware loss, arbitrary external edits to journals, removal of an entire volume, or restoring mismatched vault and database snapshots.

## Operator response

Interrupted Note batches retain a SQLite checkpoint. After the existing per-file and per-folder recovery passes, startup verifies the completed step's destination or deletion, resumes uncompleted steps, and reapplies pending references only if their base matches. No automatic whole-batch rollback is implied. If ownership cannot be proved or external content conflicts, the remaining batch is retained and startup fails closed; preserve both the vault and its data database for diagnosis.

If startup fails during recovery:

1. stop all Nuvyn processes using that vault;
2. make a byte-for-byte backup of the vault and `data/`, including hidden files;
3. preserve server logs;
4. do not delete journals or run Git cleanup until the failure is understood.

Crash and recovery paths have dedicated integration and child-process fault-injection tests. See [Testing](../development/testing.md).

