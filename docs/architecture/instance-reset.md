# Instance reset

**Development status:** foundations only. There is no enabled reset endpoint,
Settings action, offline reset command, or supported procedure that applies
this operation to a running instance.

## Contract and deployment boundary

Reset installs a verified new generation of both Vault and Data. It does not
delete from the running database, clear a mount, rewrite the old pair, or claim
physical erasure. The prior pair remains in protected rollback slots, outside
the active resource indexes. Recovery of a downloaded backup is supported on a
separate empty Managed instance, not by replacing the new active generation
over a retained journal. Do not remove a journal or either rollback directory
to retry an operation.

The initial online scope is non-root Linux Managed Storage using the packaged
supervised launcher, writable private workspace, and supported local filesystems.
Existing Legacy Docker deployments and Vite do not support online replacement.
A Legacy operator can provision a separate instance with fresh mounts while
leaving the old mounts unchanged. See [instance migration](instance-migration.md)
and [Docker deployment](../deployment/docker.md). Reconfiguring old mounts in
place is not a reset path.

## Foundation

The private candidate builder opens a fresh database with the normal migration
and defaults runner, uses normal storage pairing and Vault/History initialization,
then verifies SQLite structure, integrity, foreign keys, absence of an owner and
sessions, empty system directories, independent History identity, and the normal
Setup token gate. It hashes both trees so a copied generation can be proven
against the preparation record. This is a private result, not an authorization.

Internal credentials in a Managed generation are owned by its active Data root.
The runtime prefers that generation's master key. It may read an earlier key at
the mount root if no active key exists, preserving existing installations; a
private candidate never reads that fallback. Explicit externally configured keys
retain precedence and are not modified. Deployments using an external key do
not rotate it by resetting an instance.

Full migration export already independently verifies the encrypted package before
publication. The shared saved-file proof checks its bounded byte length and
SHA-256 by streaming. This proves that the reselected file is the backed-up
artifact. Reset snapshot capture separately records a source proof in the same
quiescent interval: Vault/Data and SQLite file identities, the actual paired
generation, typed SQLite rows, classified payload files, and the effective key.
It excludes volatile SQLite page/WAL representation. A library-level test
shows that the proof survives a clean close but differs when a note
or a SQLite record changes after backup. The internal offline installer checks
the same proof under both writer leases before preparing the cutover and again
before publishing the journal. It rechecks the isolated candidate both in the
incoming slots and after placement. The installer is not yet connected to a
durable reset confirmation or production startup.

## Activation gates still to implement

1. Bind a short-lived plan to Owner and Session, source roots and database
   identities, the exact backed-up source state, the package file proof, and the
   candidate seal. Only a complete restorable package qualifies. Require owner
   reauthentication, the published package reselected byte-for-byte, explicit
   external-writer pause and backed-up confirmation, and exact typed RESET.
   Fail closed on changes and on unknown/incomplete state.
2. After write drain and before any rename in the restarted service, verify the
   persisted authorization, the unchanged source state, the same candidate and
   setup credential configuration, then reuse the existing pair journal. Use
   the journal as authority after publication, even if the caller disconnects.
   Do not claim that post-commit startup failure automatically reverts a pair.
3. Require a deployment operator to rotate the explicitly configured Setup token
   before reset; do not treat the ordinary first-install log fallback as proof
   that safe Setup is available. Report only the outcome, never the token.
4. Bind browser state to the actual generation across tabs, including dormant
   tabs and reloads; a new owner with the same username and numeric ID must not
   regain old data. Only then enable the two-step Settings flow.
5. Exercise the formal HTTP flow, crash recovery and Setup through the packaged
   launcher in isolated Docker, and run the desktop/mobile browser checks.
   The synthetic library-level test is not that deployment acceptance.
