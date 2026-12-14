# Universal instance reset: verification record

## Phase A isolated prototype (not a release or a support declaration)

Baseline: `581d556193640040552bc8e4bfe57be35eba7fb1` on
`verify/instance-migration-phase1a`. The results recorded here are from the local lab, not GitHub Actions. CI #588
applies to the baseline and does not run this prototype.

`scripts/dev-reset-isolated-prototype.ts` uses only fresh temporary fixtures.
It has no API route, UI, launcher integration or real-storage inputs. It uses
the real writer leases, SQLite schema and WAL, storage pairing, Git history,
fresh-candidate builder, and Linux cutover/recovery engine. The old fixture has
a Note registration and body, Git commit, attachment bytes and synthetic key.
A child holds the SQLite connection, a Vault watcher, an open file and the
writer leases; a second writer is denied. The parent requests shutdown and
waits for process exit before copying, including the final committed WAL
transaction. A separate temporary checkpoint is compared by content hashes and
verified by opening SQLite and checking the pairing, Git history and payload.
This is not an encrypted portable migration package or a retained production
checkpoint.

| What ran | Result |
| --- | --- |
| Native Linux, Node 24, non-root | Six real cutover process kills; independent recovery from each state passed |
| Kill after journal publication; after saving old Vault; after installing new Vault; after saving old Data; after installing new Data | All five restored the old pair; normal writer startup was blocked before recovery |
| Kill after commit publication | New pair remained active with new pairing and History IDs; old pair matched the independent checkpoint |
| Native Linux filesystem-only probe | Closed SQLite and watcher, verified checkpoint, renamed both roots, published a create-only hard link, and synced the directory |
| Native Windows / macOS | Not run; no attached host or runner for those platforms in this round |
| Browser, actual Vite restart, Setup, repeated reset, Legacy Docker | Not part of this isolated prototype |

Run from the repository with installed dependencies:

```sh
node --import tsx scripts/dev-reset-isolated-prototype.ts
node --import tsx scripts/dev-reset-isolated-prototype.ts --filesystem-probe
```

On non-Linux (or root), the script explicitly runs only the filesystem probe,
not the Linux transaction. Its directory-sync observation is not an assertion
of durability when unsupported. The process-kill cases do not simulate loss
of power, cross-volume durability, or external writers.

## Next evidence required

The Managed engine assumes POSIX ownership/modes and strict directory fsync.
Do not remove that platform gate or reuse its Linux-only startup fence as a
Windows safety guarantee. First collect native NTFS and APFS evidence for
directory identity, access controls, junction/link rejection, verified record
publication and rename after the supervised Vite process has actually exited.
A production development adapter needs explicit local authorization and a
startup fence active before even opening SQLite, including after a mixed-root
interruption. The same isolated transaction and fault cases must pass there
before exposing the button. Do not move on to Legacy Docker or alter the
existing Managed policy based on the Linux lab result alone.
