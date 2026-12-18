# Instance reset

The supervised native development server, Legacy Docker and Managed Linux
reset the current Vault and Data in place. Reset never requires a backup.
See [operator instructions](../user-guide/instance-reset.md).

The Owner confirms RESET and reauthenticates. Under the write barrier the
server checks the handoff receipt, storage ownership and inventory and
records a grant bound to both roots, the Owner and source proof. The launcher
rechecks the grant after shutdown under both writer leases and seals the
deletion plan in Data/.nuvyn/instance-reset. Unknown resources block deletion.
Windows uses private control ACLs and pinned handles. On Linux OverlayFS,
device numbers can differ within one mount. Reset uses kernel mount IDs
from file descriptors to verify boundary membership, without replacing the
device, inode, birth time or hash in each sealed file's identity. True
nested mounts remain unsupported. Before publishing an authenticated reset
grant, OverlayFS directories are copied up with a same-mode operation and
the inventory is checked again. This keeps a later whiteout from changing
a sealed lower directory's identity during interrupted reset recovery.
The read-only inventory check never performs this preparation.

The durable phases are authorized, deleting, initializing, verified and
completed. Restart validates the remaining inventory or resumes initialization.
A completed operation never repeats deletion. Admission requires verified
storage and a completed journal. Setup uses a new generation and a one-hour
same-browser receipt or local setup token. An interruption test does not
establish power-loss durability.

[Original-path import](instance-migration.md) shares this forward journal but
installs a sealed verified candidate. Managed **import** retains its separate
cutover journal and rollback slots. Legacy adoption and candidate markers
remain startup guards for data from older builds.

## Historical design (retired)

> Historical: this documents the retired generation-swapping reset. The current contract is [original-path reset](../user-guide/instance-reset.md); a documented reset backup or development-profile flag here is not a current prerequisite.

**Implementation:** the supervised production service exposes the owner-only
flow in Settings for eligible Managed Storage. The ordinary Vite and Legacy
layouts return an unavailable reason, not an alternative deletion path.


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
private candidate never reads that fallback. Live preflight, snapshot and both
reset source checks resolve the same effective key. A historical file may be
selected only for the configured live Managed pair, not an arbitrary offline
source or restore destination. Snapshots also check selected file identity and
compare the backup's effective key with the key included in the reset source
proof. An invalid active file is not treated as absent. Explicit externally
configured keys retain precedence and are not modified or rotated by reset.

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
incoming slots and after placement. The typed proof excludes session last-seen
heartbeat time in addition to physical WAL/page changes, but retains session
identity, validity, revocation, and expiration checks.

The isolated HTTP handler requires the same Owner/Session, same-origin requests,
reauthentication, the exact downloaded bytes, explicit confirmation, and typed
RESET. The plan is otherwise memory-only with a short deadline. Restore and
reset share one private workspace lease and one create-only confirmation record.
Startup validates the deadline, source, owner session and the bound Setup token
before publishing the normal Cutover Journal. If publication has started, the
normal journal recovery is authoritative. The candidate also carries a one-time
Setup token binding, removed atomically at successful owner creation. Even if
the result workspace disappears after cutover, this binding prevents Setup
from falling back to a log token.

## Browser and deployment boundaries

A successful reset installs a new browser-storage generation distinct from the
private reset result ID. The server declares it in the HTML before first paint
and in API response headers. Local and session storage and the Draft/Board
IndexedDB names resolve in that generation. Other tabs recheck on focus, page
restore, or a generation notification; the protected browser API rejects
mutations from an older tab, even if the new Owner reused the same username
and the browser attached a fresh cookie. Old browser namespaces are isolated,
not claimed to be physically erased. Keep HTML and API responses uncached
through the reverse proxy.

The pre-reset encrypted package must pass the ordinary full-package validator
and the reselected file must match both size and SHA-256. Only standard Setup
with the bound explicit token can acquire the new instance. Binding and
minimum length are verified by the server; rotation is an operator prerequisite,
not something that the server can attest. Do not change the configured token
between preparation and successful owner creation. Full-package
archives remain normal migration packages; reset does not create a package
version or loosen validation. See [Instance reset user guide](../user-guide/instance-reset.md)
and [implementation and verification report](instance-reset-closure.md).
