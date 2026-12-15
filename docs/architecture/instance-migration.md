# Instance Migration: Export, Verification and Isolated Restore

Phase 1A provides stopped-instance export and independent validation. Phase
1B provides an opt-in authenticated live export endpoint. Phase 2A prepares
and verifies a private candidate without replacing live storage. Phase 2B adds
recoverable replacement for an isolated Linux target. These commands do not
replace [manual backup and restore](../deployment/backup-and-restore.md).

## Source boundary

Vault and Data are separate authoritative roots. Start and stop the service
through the deployment's existing controls. Before running offline export, the
operator must stop **all** processes that can write these roots (including
older Nuvyn versions, Git, SMB, and synchronization software), and prevent
automatic restarts during capture. `--offline-confirmed` is an explicit
assertion, not evidence that these processes actually stopped.

Current dev and production entry points take a Vault lease, then a Data lease,
before startup mutations. Capture takes the same two leases without taking
over an old or malformed record. These leases only protect cooperating Nuvyn
processes sharing the actual storage and locking semantics; in particular an
old process sharing Data alone will not understand the new Data lease. A
migration failure never deletes a previously existing owner record or repairs
pending transactions. The operator can use the normal recovery procedure,
then stop the application cleanly before retrying.

Offline capture copies the database and any WAL into a private directory,
opens that copy (not `getDb()` or an immutable SQLite URI), and uses SQLite
Online Backup to produce a standalone database. Source filesystem generations,
timestamps and sizes are checked per file and the data/Vault inventories are
rescanned before releasing ownership. This detects ordinary changes, not a
hostile or non-cooperating writer engineered to evade observation. Root and
configuration isolation remain an operator precondition. Staging and package
publication must be on trusted owner-controlled directories outside both roots.
The service can resume once capture reports that ownership was released;
validation, hashing for the archive, and encryption then use the private copy.

## Storage classification

| Class | Treatment |
| --- | --- |
| Authority | Whole SQLite snapshot (current schema 68, compatible reader for canonical 67) with `sqlite_sequence`, all Note content (including hidden files and empty directories), Vault ID, self-contained Git history/index/refs/packs, original attachments, recoverable attachment trash, Board binaries in `data/assets/`, encrypted Diary attachments in `data/diary-attachments/`, and the effective Master Key when present. |
| Derived | Document embeddings are retained with SQLite to preserve the current index; the known TTS cache under `data/cache/tts/` is excluded. Board thumbnails with rows in the asset catalog are preserved. |
| Runtime | Ownership records and the copied DB's replaced WAL/SHM are not in the package. Existing takeover records and unresolved filesystem or DB transactions block export. The **copy** revokes login sessions and removes Note import receipts; it does not alter the source authentication state or ever export in-memory Diary grants. |
| Browser-local | Drafts, local preferences and browser sessions are not migrated. |
| External | Deployment volumes/configuration, proxy state, host environment and secret files are not harvested. Only the explicitly selected effective Master Key is normalized to the existing Base64 key-file format, **inside** the encrypted payload. |

The [table inventory](../../server/migration/database.ts) explicitly
classifies the current non-internal tables. Unknown schema objects, Data paths,
and managed Vault state fail closed. Ordinary user files anywhere inside the
Vault are included, not inferred from their filename. Assets, Diary
attachments and trash files with no authoritative row fail rather than being
silently dropped. External Git object storage, linked worktrees, shallow or
promisor repositories, lock files, and unsupported Git configuration fail
instead of yielding incomplete history.

Nuvyn keeps these identities separate: the physical-path fingerprint used by
browser-facing Vault identity and the attachment catalog, the history Vault
UUID in `.nuvyn/vault-id`, and the stored Diary envelope identity. Their
values are preserved as needed, not conflated. Export validates the physical
generation of managed active/trash attachments on the source and validates
their byte hashes in the copy. The manifest maps live hidden-directory
device/inode/birthtime records to original relative paths when resolvable;
unmatched generations are retained with an explicit null mapping. Phase 2A rebinds the staged physical identities *after* validating content,
without changing Diary envelope AAD or the History Vault ID.

## Experimental package format

The candidate `.nuvyn` file contains a public family/version marker, random
16-byte salt and a random 12-byte nonce, authenticated as GCM associated
data. The version fixes the scrypt profile (N=131072, r=8, p=1; bounded to
192 MiB). The payload is one AES-256-GCM message with a full 16-byte tag.
The uncompressed TAR limit is 16 GiB, below the single-message GCM limit.
There is no compression expansion or separately authenticated chunk
ordering to manage. Files are streamed using tar-stream (USTAR plus a
bounded local PAX path extension); the existing in-memory Note Bundle ZIP
reader is not reused. Validate the entire GCM message before examining
TAR content. No plaintext or validation workspace is published.

`manifest.json` is within the encrypted payload and contains the package
UUID, timestamp, schema, path/generation information, and ordered typed
inventory with per-file SHA-256 and exact lengths. The encrypted manifest
is the single checksum list. Application release and deployed commit are
not claimed when unavailable to the offline tool; `0.0.0` is not a release.
The package preserves file contents, directory structure, and Git object
and index metadata, not host ACLs, times, or ownership. Package file names
must be portable. Validation rejects malformed framing, unlisted or
duplicate files, path collisions, links, special files, missing resources,
unapproved SQLite schemas and incompatible key envelopes. Password-mode
Diary is checked without unlocking it; this does not prove the old password
works. Schema and limits are compatibility gates, not a promise that future
Nuvyn versions will accept this candidate format.

## Operations and limitations

The CLI is offline. It has no live restore or overwrite subcommand. See [offline usage](../deployment/backup-and-restore.md#internal-offline-package-export).
Use separate owner-controlled staging and output paths, with space for the
snapshot, temporary authenticated TAR, validation copy, and encrypted file.
Preflight checks are estimates; working disk can still fill after a check.
Use a filesystem that supports create-only hard-link publication for the
output. Space requirements include filesystem allocation and the peak during
validation can approach twice the payload plus the encrypted output. There
is no implicit use of `/tmp` for package material.

Interruptions clean up owned staging when control returns; a process killed
without cleanup may leave a private `nuvyn-migration-*` job. Inspect the
operator-selected staging/output directories after a crash and remove only
jobs you can identify as yours and no longer active. A stranded writer record
is a safety block, not an invitation to delete arbitrary lock files. Deletion
is not secure erasure; use trusted encrypted working storage. On Windows,
ensure workspace and output ACLs restrict access before use; POSIX mode
settings do not establish Windows ACLs. A package password protects **all**
data, including the source key and password hashes; retain it separately and
never pass it on argv or publish the package.

## Data-integrity preflight and partial packages

Preflight, snapshot capture and independent verification apply the same
data-integrity eligibility rules. Capture and verification inspect their own
snapshot/extracted files and SQLite, not the live preflight response.
Unverified reads, unsafe paths and changed files are not eligible omissions;
a partial package must declare exactly the supported missing files. Package
inventory, database and Git validation are still required. Authorization,
workspace availability and free space are evaluated separately.

The authenticated online export flow first runs the read-only Data Integrity
inspection and estimates staging-space requirements. It does not repair the
source. The capture path takes a consistent snapshot, re-runs the same
integrity scanner against the copied database and files, and compares the
missing-resource set with the IDs confirmed by the user. Any new, changed, or
unsupported finding aborts publication.

Legacy complete/partial packages use manifest versions 1/2 and retain their
original verification and isolated staging behavior. Legacy complete packages
are no longer eligible for overwrite restore. Only paired instances can make
new complete packages. Paired complete/partial
packages use versions 3/4 (5/6 for Owner enrollment) and require the manifest identity to exactly match
both SQLite and the Vault marker. A partial package contains a canonical issue
list. Only these missing resources may
be omitted: a registered Note Markdown body, a registered current-Vault Note
image, an attached Diary ciphertext file, or a registered Board asset. All
other missing or critical state blocks partial export. The manifest remains
inside the authenticated encrypted archive; the validator independently
recomputes the issue set and requires an exact match. Partial packages can be
verified and staged in an isolated private directory, but they cannot replace
a running or target instance.

The scanner includes SQLite integrity and foreign-key checks, current Vault
Note and image state, encrypted Diary attachment envelopes, Board scene and
asset state, pending cross-store journals, Master Key compatibility, and the
existing Knowledge Integrity dependency scan. It treats registrations from
other path-derived Vault keys as historical/unverified and never searches
those roots or removes their rows. Git self-containment and the complete
snapshot contract are revalidated during capture; they are not a durable
database-to-Vault pairing proof.

## Stable database–Vault pairing

Phase C stores one UUID and its provenance in SQLite `settings` under
`storage.pairing` and in `Vault/.nuvyn/storage-identity.json`. It represents
the relationship between the two stores, not a deployment lease or a
filesystem generation. History's existing UUID identifies Git history; the
attachment `vault_key` is derived from the path; Diary's envelope ID retains
its original cryptographic responsibility. Pairing does not authorize reading
attachment data as the old inode or waive existing hash/generation checks.

Both missing is **unpaired**; exactly one side or a pending enrollment is
**incomplete**; unreadable or malformed evidence is **unverified**;
contradictory valid records are **mismatched**. Only two equal valid records
with no journal are **paired**. Incomplete, mismatched or unverified pairs stop startup
before mutation unless the original journal can be recovered; old unpaired
instances still start normally. Only paired instances may create a complete
package. Unpaired instances can create explicit non-restorable partial
packages for eligible, confirmed omissions. Schema 68 is current. Readers must recognize the manifest version. Versions 1/2 remain independently verifiable without acquiring paired status. Partial packages stay
non-restorable at every version.

Startup pairs only new empty roots before seeding, while holding both writer
leases and before admitting requests. It never bootstraps two markers on
legacy upgrade. A stopped legacy instance can be enrolled with
`migration:offline -- enroll-pairing` using the same `--vault`, `--data`,
`--staging`, `--offline-confirmed`, and source-key arguments as offline
export, but with `--input` pointing to a trusted, known matching version-1
backup and `--known-matching-backup-confirmed`. The encrypted backup is
independently verified before a fresh snapshot of both stores is compared by
the full inventory of directories, lengths, and file digests, and compares
typed SQLite rows after both snapshots pass schema/integrity verification.
Only the export-generated session revocation timestamp is excluded from the
row comparison. Filename matches, path equality, or operator confirmation
do not suffice. Changes to business data or Git files cause refusal. Do not
manufacture evidence by exporting the questionable current instance. If historical proof is unavailable, the Owner may separately authorize the current combination through Settings.

An independently trusted **offline checkpoint** is another evidence source.
It must be a private directory with `vault/` and `data/` copied together at
one known quiescent checkpoint. Use the same authoritative layout as the
migration inventory (no generated caches or writer files), including any
required master-key material, and a standalone, fully checkpointed
`data/nuvyn.db` in DELETE journal mode. Do not copy only the main database
file from a running WAL-mode instance. Keep the checkpoint separate from
live storage and the staging directory. This directory contains sensitive
data; keep it in encrypted, access-controlled storage.

Record its digest in trusted backup metadata at capture time (or verify it
against an independently authenticated backup catalog before recording it):

```sh
npm run migration:offline -- fingerprint-pairing-checkpoint --checkpoint /backup/checkpoint
```

Then use `enroll-pairing` with the same stopped-instance/source-key arguments
and `--known-matching-backup-confirmed`, replacing `--input` with
`--checkpoint /backup/checkpoint --trusted-checkpoint-sha256 <recorded-digest>`.
The digest covers both roots, including every file's bytes and the raw SQLite
file. It detects changes, not provenance: a digest computed now from an
unverified directory, matching timestamps, or owner confirmation alone is
not evidence. The command hashes the checkpoint without modifying it, checks
the digest before opening the private SQLite copy, and compares all typed
rows (including session revocation timestamps) plus the exact non-database
inventory against a freshly validated live snapshot taken while stopped. The
presence of the Vault’s `.nuvyn/` container alone is ignored in this comparison
because taking the writer lease can create it; its contents are not ignored.
The checkpoint can prove storage ownership even if both sides record the
same confirmed missing Note, missing registered attachment, or well-formed
foreign Note image registration. The CLI reports retained findings as codes
and counts. Present files still pass the existing inventory, content and
physical-identity checks. A foreign registration is preserved as a row, not
matched to a live file or recycle-bin entry. Unknown findings, unsafe paths,
unverifiable files, bad SQLite schema or foreign keys, incomplete cross-store
transactions, and identity conflicts still stop enrollment.

If the SQLite rows or authoritative inventory differ, the command does not
enroll. The program can check the digest and exact evidence, but it cannot
tell whether a newly supplied digest really came from a historical backup.
Use independently trusted backup metadata; do not compute a new digest
from the candidate instance to approve it. Pairing does not repair files,
rebind or delete registrations, change migration eligibility, or make a
partial export restorable. Package and SQLite schema versions are unchanged.

Enrollment first commits `storage.pairing.pending` durably in SQLite with
physical root and database generations and the expected prior unpaired state, for **replay only**. It stages and syncs the Vault
marker, publishes it create-only, then commits the final SQLite key and
removes the pending key atomically. Restart resumes only the previously
recorded UUID for the same root generations, without overwriting a conflicting
record. The transient file is never packaged. Installed restore verifies the
pair before startup, and startup checks it before reconciliation. Both new
markers travel with the full package; changed paths still require the normal
attachment rebind. Process recovery does not imply uniform hardware
power-loss guarantees on filesystems that do not support directory sync.

See [Data Integrity](data-integrity.md) for the inspection boundary and
remaining repair limitations.

## Phase 1B: live export API

Vite development creates a private, marked `.nuvyn-migration/` under the
project root at startup. It is excluded from Git, the build context, Vite
watching and the packaged Vault/Data. Both standard Compose files provision a
persistent named volume at `/app/migration` with an existing non-root writable
`work` directory. Do not use the container's small `/tmp` tmpfs.

Server-only `NUVYN_MIGRATION_WORK_DIR` overrides the default. Point it to an
existing, service-owned, writable directory outside Vault, Data and restore
control. Invalid overrides are neither created nor silently replaced. Unknown
pre-existing default directories are not adopted. Keep staging on trusted
encrypted storage with adequate space for snapshot, verification and package
copies; the task checks its required space separately. On Windows put the
project or override on a private ACL-protected location; POSIX modes do not
configure NTFS ACLs. Startup can continue normally when the optional
workspace is unavailable; incomplete durable cutovers still fail closed.
Only the marked transfer job is eligible for automatic cleanup, never the
entire mount or any still-needed restore candidate.

The same-origin `/api/migration/exports` endpoint supports:

| Method | Semantics |
| --- | --- |
| POST | JSON `{ ownerPassword, packagePassword, externalWritersPaused: true }`. Re-verifies the current Owner with the existing bounded KDF. Requires a distinct package password of at least 12 characters. Holds the request and sends a no-store attachment only after full verification. |
| GET | Reports whether the feature is enabled and the caller's current stage: idle, preparing, quiescing, snapshotting, packaging, verifying, ready, or cancelling. Does not expose another session's job or touch persistent session state. |
| DELETE | Cancels the current job only for its creating session. POST and DELETE require an explicitly allowed Origin. |

No URLs or task IDs act as credentials. There is one export at a time; no
retained package history. Disconnect, cancellation, expiration or revocation
of the initiating session terminates the job. A stalled request/body, drain,
job and download have independent deadlines. A client or reverse proxy must
allow the original POST to remain open during export. A verified encrypted
package is streamed with backpressure and released on completion or abort.
Credentials and plaintext are never sent back or logged. Auth session rows
are revoked in the copied DB only.

The instance gate sits before authentication and all routes, including GETs
that can update Board last-opened state, clean Diary attachments, or initialize
History. Only static liveness and the exact export controls bypass ordinary
admission; the controls use read-only session lookup and never maintain the
source auth session. The Ledger recycle-bin timer is gated. Deferred auth
pruning, AI stream producers and both forms of AI compaction, and integrity
stream producers retain independent leases until their work ends, not until
the socket closes. Diary capability expiry invalidates in-memory grants only.
Reference/link refreshes are read-only over authoritative stores; Note TTS
cache is derived and excluded.

Order: lifetime writer leases for Vault and Data → instance gate → existing
Vault/Git/domain queues and SQLite transactions. The export coordinator is
not admitted as a normal writer. It closes admission, waits at most 20 seconds
for already admitted work, then takes a SQLite backup from the open instance
connection and scans/copies the filesystem. It never copies a live WAL or
reuses the source database for post-capture verification. Inventory
generations are compared again before reopening the gate. Private hashing,
normalization of the copied DB, archive creation, encryption and full
verification continue with new requests admitted. Failure reopens admission;
there is no persistent maintenance setting.

The live barrier is cooperative and cannot fence SMB, Git on the host, other
processes that ignore Nuvyn's writer ownership, or hostile external writers.
Pause those before capture. Detectable changes cause failure; the operator's
explicit acknowledgement is not proof that external writers stopped.

Startup cleans a single reserved active-job directory inside the purpose-
marked workspace under an exclusive writer ownership record. It never scans
for or removes similarly named directories elsewhere. An unsafe or
unavailable optional workspace leaves the rest of Nuvyn operational and
blocks export. A crashed or abruptly removed volume may still require
operator inspection; cleanup is not secure erasure.

## Phase 2A: isolated restore staging

Create a fresh, empty and private directory on trusted encrypted storage,
separate from *both* existing Vault and Data. No live storage needs to be
mounted. Do not use tmpfs or a sync/SMB working folder. Use the image or code
version you plan to validate; this phase only supports the exact known schema
and includes no schema upgrade step.

```sh
npm run migration:offline -- stage-restore --input /backup/instance.nuvyn \
  --staging /isolated/empty-work --isolated-staging-confirmed
```

This checks the complete GCM tag before interpreting the archive. The same
strict formatter, path checks, checksums, schema (including integrity and
foreign keys), Git self-containment, assets, sessions and key/envelope checks
used by verify apply before rebinding. Candidate bytes are extracted into a
unique private directory. Existing Vault/Data directories are never opened as
output paths. A failed or normally cancelled staging run removes its own
work; interruptions may still leave sensitive files in an owned private job.

Operational attachment records keep the same IDs, lengths and hashes. The
candidate uses its own Vault path key and device/inode/mtime. For trashed
images, both the active provenance record (when present) and the recycle-bin
row use the verified quarantined file's identity. Completed restore history
and audit rows remain unchanged. Unmatched hidden directory generations are
preserved as inactive data; collisions or unverifiable target identities
block staging. Known hidden directories use the candidate's actual
device/inode/birthtime; document IDs do not change. The operation is one
SQLite transaction, followed by a check against the staged files and copied
DB. Empty or incompatible explicit target key overrides cannot replace a
different packaged key. Portable fallback key bytes, Diary AAD, password-mode
envelope, and History Vault UUID remain unchanged. Staging cannot prove that
a protected Diary will unlock without its password.

The command reports `restore-staged` and the candidate directory, not
`restored`. That directory contains readable Vault files, SQLite and any
packaged Master Key. Protect and clean your private working volume; removal
is not secure erasure. Moving the candidate invalidates its path-scoped
attachment identity, and a copy can also change physical generations. Do not
manually use this output to replace a running or stopped instance. Use the
Phase 2B procedure below for independent final placement and rollback. No
restore endpoint, Settings UI or Setup import is included in Phase 2A.

## Phase 2B: offline replacement and crash recovery

This phase supports a **stopped, isolated, non-root Linux target**. Keep
Nuvyn and other writers (including SMB, sync and backup automation) stopped
through the replacement. Do not point these commands at the source instance
or a production mount. The exact canonical Vault and Data paths must match
the paths the restored application will use.

- Each existing target root must be a renameable directory **under** its
  dedicated private, operator-owned storage parent. Mount the parent, not the
  root being replaced. Direct Docker bind/volume mounts at the final root,
  nested mounts, network/sync filesystems, and RAM disks are not supported.
  Directory synchronization must actually succeed; no best-effort fallback
  is allowed for publication.
- Set `NUVYN_MIGRATION_RESTORE_CONTROL_DIR` for both the command and the
  restored service. It must be a fresh 0700 directory in a separate 0700
  parent, outside Vault, Data and the private staging workspace. Do not
  automatically purge or relocate it. Configured service startup holds the
  same external writer lease as restore, before opening SQLite.
- Use a private, durable staging directory and an authenticated package.
  Ensure each destination has enough space for the new copy in addition to
  the original (retained) data. If a target Master Key file is set, keep it
  outside Vault, Data, staging and control; its bytes must match the key in
  the package. Existing target data is not merged.

```sh
export NUVYN_MIGRATION_RESTORE_CONTROL_DIR=/isolated-control/state
npm run migration:offline -- apply-restore --input /backup/instance.nuvyn \
  --staging /private/restore-work --vault /vault-volume/private/instance \
  --data /data-volume/private/instance --stopped-isolated-target-confirmed
```

The command re-authenticates the package, places one incoming root on each
destination filesystem and rebinds attachment generations and hidden folders
against those files. Attachment rows use the *final* Vault path key. The
following are separate operations, not one cross-volume atomic rename:

1. Flush both incoming and original trees; publish a durable journal that
   records both path pairs, their physical generations and their parents.
2. Publish durable guards on both storage parents before releasing the old
   inner writer locks. The external lease stays held.
3. Rename each old root into its sibling reservation, then move its incoming
   root into place. Synchronize both directories changed by each rename.
4. Recheck final bytes, SQLite, key, hidden directory bindings and attachment
   generations. Publish commit only after both roots validate. Keep both
   original trees as `previous` inside the private sibling reservations.

If interrupted before durable commit, recovery returns **both** roots to the
old pair. After commit, recovery proves the new pair remains installed and
does not revert it. There is no guesswork on unrecognized generations;
failure to prove either side blocks startup. Startup with the same control
configuration reconciles unfinished work before opening the stores. Without
that configuration it still refuses to start while either guard is present.
The same recovery is available explicitly while the target is stopped:

```sh
npm run migration:offline -- recover-restore \
  --vault /vault-volume/private/instance --data /data-volume/private/instance \
  --stopped-isolated-target-confirmed
```

Recovery is idempotent, returns `committed` or `rolled-back`, and does not
delete either generation. If staging was interrupted before any journal was
published, no formal root was moved; private unjournalled staging artifacts
may need operator inspection before a new attempt. Do not delete guards,
writer ownership or journal files to bypass a blocked startup. Foreign host
or ambiguous ownership is not automatically taken over. The control
directory and reservations describe one operation; retain the complete pair
and the journal for this phase. In a container, a new hostname can prevent
proof that the original lease is stale; do not override that refusal. Manual rollback of later user edits after a successful cutover is
not provided.

CI exercises a production-image restore under two independent volume mounts,
plus exact interruption/recovery states with actual process termination.
A SIGKILL result does not prove hardware power-loss behavior or validate a
NAS mount. Windows/macOS remain supported for package export, verify and
staging, not for the root replacement itself. Setup and Settings UI are
outside this phase.

## Phase 3: browser entry points and offline handoff

On the source, choose **Settings → Data & Maintenance → Instance migration**.
When the migration workspace is available, the Owner can re-authenticate,
confirm external writers are paused, and download one encrypted package with a
separate password. Leaving the section cancels a pending request. Browsers
supporting a save-file picker stream to disk. The download fallback is limited
to 64 MiB; for larger packages use a streaming browser or the offline command
above. Keep the package and its password separate.

On an uninitialized isolated target, choose **Import from a migration package**
on Setup. With an available migration workspace and the one-time Setup
token, the browser can upload and verify the package. The verifier checks exact
origin, shares the normal Setup attempt limit, admits one job at a time, checks
declared and received size and available workspace, and uses the same
authenticated package verifier as the CLI. Nothing is applied. The encrypted
upload and temporary decrypted files are removed when the check ends; startup
recovers the marked workspace after interruption. Keep the work mount private,
and do not log request credentials (in particular the Setup token or package
password headers) at the server, reverse proxy or observability boundary. Use
HTTPS or a trusted loopback connection.

To apply, keep the original encrypted package, stop the target and all other
writers, and follow the Phase 2B host command with the same target paths and
control directory. Do not create a new Owner first. The offline command
authenticates the package again; a successful browser check is not permission to
replace files. After starting the restored instance, sign in with the source
Owner account. Old sessions are invalidated. Browser preflight is optional;
when the target cannot run it, use the offline verifier and command directly.
The verification-only endpoint cannot authorize replacement.

### Supervised original-path browser restore

Native development and legacy production use the Setup and Owner restore endpoints under a supervisor. A fresh instance requires bootstrap authorization or a valid same-browser reset receipt. Replacement requires a live Owner session and password. Store the verified cleartext candidate under the private Data reset control directory. Verify pairing, key compatibility, capacity and a trial SQLite rebind before review. Only explicit confirmation under the write barrier creates a durable grant binding the manifest digest and current instance proof.

After shutdown, under both writer leases, recheck the grant, source inventory and candidate before removing owned files. Preserve root directories and the sealed candidate. Publish synced files create-only, rebind a separate database copy to the installed Vault, rotate the instance generation and verify both trees before admission. Restart resumes the durable operation forward. Keep an independent encrypted backup because this mode has no rollback slot. Process interruption tests do not establish hardware power-loss durability.

## Production layout compatibility (option B)

The standard Compose files leave existing instances in `legacy` mode. Their
Vault bind path and `nuvyn-data` volume do not change. Compose supplies a
separate private named migration volume at `/app/migration`; its `work`
directory enables online export. None of that volume is included in a package.
Work is not stored in the container's tmpfs.

A fresh Linux target can opt into `NUVYN_STORAGE_LAYOUT=managed` using **empty,
separate target mounts**, with the Vault bind directory owned by UID 1000.
The existing mount destinations are now parents. Within each, the active root
is `.nuvyn-instance/active`. Both private storage parents are bound by the
same random identifier recorded in the independent migration control volume.
A mismatched pair, missing control state, or existing legacy content fails
closed. Provisioning does not move user data. If interrupted before initial
provisioning can prove a pair, inspect the fresh mounts before retrying; the
runtime does not adopt arbitrary partially created directories. Managed root
renames still use the existing cutover journal and supported filesystems.
Keep the control volume with the two managed mounts.

Do not set managed mode on an existing legacy instance in place. To adopt
managed storage, keep the legacy mounts unchanged, download an encrypted
package, and use distinct fresh managed target mounts. Keep the previous
deployment available until the restored instance has been checked. When a
subsequent import targets a managed instance with existing data, the intended
behavior is a complete replacement of both roots, never a merge, with the
previous pair retained by the cutover protocol. The browser restore
orchestrator and retained-generation lifecycle are separate acceptance gates;
this layout layer does not make a Setup verification request apply a restore.

### Managed browser restore

For the opt-in managed Linux storage layout, run the production image with its
default launcher. A fresh instance can verify and import from Setup with its
bootstrap token. An initialized instance uses **Settings → Instance migration**
and must reauthenticate the target Owner, pause external writers, and explicitly
confirm whole-instance replacement. It does not merge data. The previous Vault
and Data remain paired in the existing cutover rollback slots. The destination
sign-in uses the source Owner; old sessions are not transferred.

The browser uploads an encrypted package into a size-bounded private work volume.
Only a fully verified candidate and a bounded manifest are retained for review,
for ten minutes or until cancellation, session loss, or a restart before
confirmation. Package and Owner passwords are not written to storage. The
validated candidate contains unencrypted instance data and must remain on a
private, trusted migration volume. Confirmation checks the active storage
generations under the write barrier; a durable handoff starts only after the
server drains requests and background writers, closes SQLite, and releases its
lifetime writer leases. The launcher restarts the unprivileged application; it
does not need a Docker socket. Before opening the live database, the cold path
verifies the candidate against the manifest again and uses the same dual-root
cutover journal as the offline command. Only the opaque attempt ID exposes a
minimal final outcome, not credentials, paths, or package metadata.

Legacy installations keep their storage in place and their online export and
Setup preflight, but do not offer browser replacement. The browser cannot start
another replacement over a retained cutover journal. This checkpoint does not
claim production acceptance or automatic reclamation of orphan slots interrupted
before journal publication; the existing cutover refuses to adopt unknown
slots. Installations should continue to take independent backups.

## Eligibility after archival removal

[Data Integrity cleanup](data-integrity.md#d3-archival-removal) is an explicit
Owner operation outside export. A review, a repair archive or a successful
cleanup never grants export permission. Settings repeats inspection and
migration preflight after a confirmed operation. A failed preflight leaves
eligibility unknown. Export still rechecks the captured snapshot independently.

Foreign registrations, including protected ones, still block both export modes.
With only supported missing resources remaining, the existing partial rules
and pairing requirements apply. Complete export still requires a trusted pair,
a clean eligible snapshot and available staging space. No manifest, restore
allowlist or SQLite schema change accompanies this workflow.

## F1 pre-enrollment backup format

The pre-enrollment archive is a separate authenticated checkpoint, not a
migration package. Its version-1 manifest uses the
`nuvyn-pre-enrollment-backup` format and records the validated storage
inventory, original Vault key, history identity, hidden-directory bindings,
and the allowed integrity findings. It does not assign a pairing ID. The
ordinary Migration Package Validator rejects this format.

The writer uses the existing SQLite backup, inventory, TAR framing, and
encryption code. It authenticates and validates a separate extraction before
publishing a file and rechecks the captured source generation. Recovery
authenticates into a new private directory and verifies the inventory,
database structure, resource hashes, declared findings, and Git history.
The copy retains database rows, including runtime authentication records;
treat the backup and extracted data as sensitive. The copy's physical
attachment and directory identities are not those of the original Vault.
Do not install it over a running instance or treat it as independently
trusted historical pairing evidence.

Settings → Data & maintenance → Data Integrity shows the pairing state. Only
an unpaired instance with a configured private work area can start Owner
enrollment. Prefer verified historical evidence when available. Otherwise,
confirm the exact current roots, pause external writers, generate and save the
verified encrypted backup, then select that exact file and reauthenticate.
The server checks the saved bytes by size and digest, repeats capture under
maintenance, and compares both the file inventory and the typed SQLite rows.
A changed or expired plan requires another backup. A valid plan reuses the
existing durable pairing journal; crash recovery preserves its original ID
and origin. Enrollment itself does not modify business records.

Owner-enrollment backup and recheck can preserve obsolete Note registrations for
exact, valid `diary/YYYY-MM-DD` paths. The original rows and integrity findings
remain in the archive, and any existing Markdown is kept in the verified file
inventory. A missing body is not reconstructed, and this is not evidence that
the day was imported. Invalid dates, other invalid paths, ambiguous filenames
and unsafe filesystem objects remain blocked. This exception does not apply to
historical evidence enrollment, full/partial migration or cleanup.

The separate Data Integrity cleanup review can archive a canonical legacy
Diary **Note registration**, never the Diary entry itself. While these are
the only critical findings, ordinary Notes and foreign image registrations
remain read-only. The candidate must have no current Markdown, no evidence
of a historical body, and no unresolved reference protection. An encrypted
Diary entry for the same date is not required and is not evidence that
the legacy Markdown was imported. Any ambiguity leaves the row protected.
The normal encrypted cleanup backup and
exact-file reselection are required; confirmation rechecks evidence under the
existing writer fence. The archive can restore the metadata to an isolated
copy without creating or changing any Diary body.

An Owner enrollment records `owner-enrolled`, not `verified-backup`. A
verified migration from that origin is version 5 (complete) or version 6
(partial); versions 1–4 retain their existing interpretation. Version 6
remains blocked from formal restore and uses exactly the existing omission
allowlist. Complete restore preserves the original origin. A version-5
migration package does not qualify as historical attachment rebind evidence.
The standard browser download fallback is size-bounded; a browser that
implements the native file picker can stream larger backups to disk.

## Recovery artifacts

| Artifact | Verification and extraction | Replacement or evidence |
| --- | --- | --- |
| Complete v1 | Offline verify and stage | No cutover. An independently trusted matching v1 can establish historical pairing. |
| Complete v3 | Verify and stage | Full replacement. Only independently trusted matching v3 with recorded digest qualifies for image rebind. |
| Complete v5 | Verify and stage | Full replacement, Owner enrollment origin. No historical provenance claim. |
| Partial v2 / v4 / v6 | Verify and stage with declared omissions. Respectively unpaired, paired and Owner-enrolled. | No replacement or pairing evidence. |
| Pre-enrollment checkpoint | Separate authenticated extraction via `stage-enrollment-backup` | Retains unpaired rows and known findings. No automatic rollback or proof of prior ownership. |
| Repair backup | Scoped validation. Attachment recovery uses the isolated copy tool. | Only the recorded operation, no full restore. |
| Cleanup archive | Validate and recover eligible metadata on a separate database copy | No missing bodies or files, no full restore. |

See [scoped recovery](data-integrity.md) and [offline extraction](../deployment/backup-and-restore.md#pre-enrollment-checkpoint).
