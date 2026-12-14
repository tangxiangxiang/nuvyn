# Instance replacement lifecycle: design only

> Historical: this documents the retired generation-swapping reset. The current contract is [original-path reset](../user-guide/instance-reset.md); a documented reset backup or development-profile flag here is not a current prerequisite.

This document does not add a Legacy reset, in-place adoption or generation
deletion. For deployed storage, the existing migration and cutover protocol
continues to be authoritative.

## Legacy initialization and Managed adoption

| Option | Safety and implementation | Operator effort / NAS fit | Decision |
| --- | --- | --- | --- |
| A. Fresh storage replacement | Provision a fresh Vault and independent Data volume; retain the original pair. No transaction across old mounts is needed. | Low to moderate. Works with default Legacy Compose, but requires explicitly distinct mounts, an isolated service during validation, and a controlled service switch. | Use for a blank instance. |
| B. Offline Legacy reset in place | The root of a bind mount or named volume cannot be treated as a renameable sibling. Copying or deleting across mounts cannot make the Vault and Data switch atomic. | High. Needs a new durable two-store transaction across filesystems, storage ownership and symlink protections, plus Mac/Windows/Linux crash and interruption validation. NAS storage guarantees cannot be assumed. | Do not implement. |
| C. Managed adoption via migration | Verify a complete encrypted package before restoring to a new Managed target. Use the existing validator, identity rebinding, and cutover; do not reinterpret the old mounts as Managed. | Moderate. Fresh Vault, Data and dedicated migration/control storage under supported non-root Linux Docker. Extra storage and a brief cutover are required. | Use when existing data must survive and future online replacement is wanted. |

For A, use a different Vault bind path, an explicitly distinct Data volume
(the stock Compose file can name the same volume across projects), and
independent control/work storage when relevant. Validate the target on an
isolated port; stop old application and external writers before switching the
public endpoint. Retain the original mounts, deployment settings and any
external Master Key configuration. To return to the old instance, stop the
new writer first; any changes made on the new side are not merged back.

For C, quiesce the source and obtain the final verified complete package for
the switchover. A partial export or pre-enrollment backup is not a restore
input. Verify pairing and History identities, Note and attachment rebinding
under the target layout, and actual decryption of Diary/AI data. A configured
target external Master Key must match the package; it is not changed.
Validate the restored service before switching traffic; retain the original
Legacy pair as rollback evidence. No second NAS service may write to the old
mounts during migration or validation of the replacement.

## Retained generations: shared Reset/Restore finalization

The existing cutover journal proves physical generations and both sibling
slots, and startup distinguishes committed, rolled back and unresolved
switches. Recovery of a committed journal currently requires the old pair
to exist in both slots. Deleting either slot or only the journal is not a
supported way to enable another replacement.

Recommended future operation: **Finalize replacement**, shared by Reset and
Restore. Require Owner reauthentication and explicit irreversible consent
after acceptance of the new generation, and proof of a separately saved,
validated, recoverable backup of the pair about to be released. Do not offer
finalization for an outstanding, ambiguous, or rolled-back cutover; those
need their existing recovery path.

Under the existing control lease and storage writer fences, prove the
committed journal, both active identities, both previous identities and
their slot/parent boundaries. Check active pairing, SQLite, resource
integrity and operational readiness; never use that check in place of
independent backup verification. Seal finalization intent durably before
releasing either previous root. Bind it to the exact journal and active/
previous pair, not a configurable path or a browser-supplied identity.

A minimal additional durable finalization state is necessary: startup
must distinguish an authorized partial release from a missing backup in
an ordinary committed cutover. Recovery must re-prove both active roots,
resume only the recorded release, and stop on unknown occupants or
identity drift. Sync each filesystem's affected parent; retire journal,
markers and slots under the same fence only after both releases are
durable. Until retirement is recoverable, keep replacement blocked.
Never claim physical erasure on SSD, snapshots, backups or NAS storage.

Acceptance: real isolated process interruption before intent, between
Vault and Data release, and throughout retirement; no ambiguity on restart
or deletion of active/unknown content; retain rollback until authorized;
independently recover archived data; then prove a second complete Reset or
Restore succeeds. No additional database table or migration-package version
is needed to investigate this design.
