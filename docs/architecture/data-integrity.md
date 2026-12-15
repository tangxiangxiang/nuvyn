# Data Integrity

Data Integrity is an explicit, read-only inspection of the configured SQLite,
Vault and Data roots. It is available from Settings and is also used by online
instance-migration preflight. Inspection does not repair, delete, re-register,
or rewrite source data. It is not a periodic background scan.

## Authority and identity boundaries

SQLite is authoritative for structured records and resource registrations;
the configured Vault and Data directories are authoritative for their physical
files. Cross-store operations can still be interrupted between those writes,
so durable journals and recovery paths remain part of the consistency
boundary.

The current attachment Vault key is derived from the configured Vault path.
The History UUID in `.nuvyn/vault-id` identifies a Git history, but is not a
shared database-to-Vault identity. Neither value proves that a legacy
database and Vault are the original pair. Records under other path-derived
keys are reported as historical or unverified and retained. Do not infer
ownership from a filename or attempt to recover an original path from a key.

## Inspection coverage

The service checks:

- **Note:** document paths and Markdown-file presence, unregistered Markdown
  files, and the existing bounded Knowledge Integrity reference scan. It does
  not return Note bodies in the report. The reference scan reads Markdown to
  inspect links and dependencies.
- **Attachments:** current-Vault image registrations, resource identity,
  MIME type, byte size, SHA-256 and (for live roots) physical generation;
  image files without a current registration; trash records and trash-file
  hashes; and registrations under other Vault keys. Foreign records are not
  inspected by searching other roots.
- **Diary:** attached ciphertext-file presence and envelope shape, pending
  attachment transitions, and Master Key compatibility. Ciphertext content is
  not decrypted; Password Mode Diary content is not unlocked by inspection.
- **Board:** pending asset-cleanup journal rows, asset presence and hashes,
  unregistered files, asset-reference owners, and stored scene validity.
- **Ledger and system:** SQLite `integrity_check`, `foreign_key_check`, schema
  version, Master Key compatibility, and selected unresolved cross-store
  journals. This is not a complete semantic audit of every Ledger relationship.

A registered file is only missing when absence is confirmed under an
available root. Permission and I/O errors are unverified, not missing.
Unsafe paths and non-regular files are critical. Board asset reads check the
same file before and after a bounded read; a replacement, deletion or
modification during inspection is critical, while a stable file with the wrong
registered size or digest is mismatched. The same physical checks prevent
Note, Diary, registered images and trash from treating an uncertain read as
an eligible omission.

Inspection refuses symbolic links and unsafe paths, is bounded, and reports an
incomplete scan when limits or filesystem errors prevent a complete result.
Status values distinguish missing, unregistered, mismatched, orphaned,
historical, unverified and unrecoverable states. Severity is advisory; a
`repairable` label does not mean a repair action is available.

## Repair boundary

Settings supports inspection, recovery of verified missing Note bodies and
explicit archival removal. The repair API also supports rebind of individually
proven active Note images. Inspection never schedules a mutation. Unpaired
storage allows inspection only for these operations.

A clean scan does not prove that the configured Vault and database are the
intended pair. New empty stores are paired at initialization. Legacy stores can establish historical matching through independent evidence or record explicit Owner enrollment without claiming historical proof. Complete export requires a paired source. Replacement requires an eligible complete package.
Legacy instances remain usable without automatic enrollment; see the
[Phase C protocol](instance-migration.md#stable-databasevault-pairing).

## Mutation prevention and migration

Board asset deletion now records a durable cleanup journal before removing a
binary. Failed cleanup remains pending and retryable; assets in that state are
not exposed as available resources, and new references are rejected until
cleanup completes. This addresses the confirmed Board deletion ordering risk.
It does not establish the cause of previously observed missing Note bodies or
foreign-Vault image registrations; those causes remain unknown without
instance-specific evidence.

Instance Migration reuses this inspection for preflight and repeats checks on
the captured snapshot. See [Instance Migration](instance-migration.md) for
complete and partial package semantics and their restore restrictions.

### Phase D: repair preparation and missing Note body restoration

The authenticated repair preparation API previews one `document-file-missing`
issue at a time. The plan describes restoring the body at its original
path while keeping the original document ID and metadata. Preparing a plan
or backup does not write a Note body or delete an orphaned row.

- `POST /api/data-integrity/repair/plan` accepts `issueId` and `resource` (the
  observed relative Note filename). The server rechecks the issue and binds the
  result to the current Owner session for five minutes. The preview contains
  only the planned action and affected counts, not metadata contents.
- `POST /api/data-integrity/repair/backup` accepts the plan ID, Owner password,
  distinct backup password (at least 12 characters), `confirmed: true` and
  `externalWritersPaused: true`. Both endpoints require an allowed Origin.
  The server re-authenticates the Owner and rechecks persisted rows, pairing,
  storage generations and path absence while application writes are drained.
  The session, expiry, and state are checked again before returning the backup.
- The encrypted `.nuvyn-repair` download is limited to 1 MiB of plaintext and
  holds the scoped plan, original document metadata, tag relationships and
  hidden status, and expected physical/pairing evidence. The plaintext format
  is versioned repair JSON, **not** a migration tar or a whole-instance backup.
  The existing authenticated encryption envelope is reused; the server
  decrypts and compares the result before releasing it.
- Private temporary files live outside Vault and Data in a dedicated,
  purpose-marked child of the configured workspace. Only one backup uses that
  workspace at a time; temporary artifacts are cleared on exit or next
  startup. Keep the downloaded backup and password securely. This endpoint
  returns bytes, not proof the client durably saved them. For a selected
  Git candidate, apply requires an explicit save confirmation and the exact
  encrypted bytes returned for that plan and candidate.
- Note repair requires paired storage throughout preparation and execution, in addition to document-specific Git evidence.

`POST /api/data-integrity/repair/candidates` takes the plan ID. Discovery is
read-only. It offers up to eight reachable, covered Git revisions of the same
path and document generation, with captured time, SHA, byte size, and a bounded
plain-text preview. It verifies the Vault history identity, captured tree,
regular Git blob, the exact blob bytes and the coverage-record body digest.
An old revision with only a matching filename is never offered. The attachment
recycle bin is not a Note history source. Drafts, unverified standalone copies,
and external backups are not accepted as body evidence by this API. This step
does not import or search those backups, infer a renamed historical path,
create missing parent folders, or create an empty placeholder.

To select a candidate, pass its `commitSha` when requesting the backup. After
saving that backup, call `POST /api/data-integrity/repair/apply` with `planId`,
`commitSha`, `ownerPassword`, `confirmed: true`, `externalWritersPaused: true`,
`backupSaved: true`, and the file's bytes in base64 as `savedBackup`. The server
requires a second Owner password verification and checks that the uploaded
bytes match the server-verified backup for this exact plan. It stages a
durable encrypted copy before taking the maintenance and Vault write locks
and rechecking the source, original rows, and destination. It publishes with
an atomic create-only link and verifies the resulting bytes. It does not
apply historic metadata or change Git or SQLite. It refreshes the link index
and invalidates attachment references. An occupied target or pending recovery
blocks the write. A consumed or expired plan must be rebuilt; unverified
records are left untouched.

### Phase D: rebind one proven active Note image after relocation

Only a known, independently trusted **v3 complete migration package from the
original Vault location** can currently provide the required historical
evidence. It must have an independently recorded SHA-256 and pass the existing
whole-package validator. The package and target must have the same verified
storage pairing and History UUID. The exact original active registry row,
including original physical generation, and the file's ID, path, MIME, bytes
and SHA-256 must agree. The current image must be an unchanged, safely readable
regular file, but may have a new physical generation. A recent checkpoint
captured from the questionable instance does not establish historical ownership,
even if the checkpoint was sufficient to enroll the overall storage pair.

1. POST the binary package to `/api/data-integrity/repair/attachment/plan`.
   Send `Content-Type: application/octet-stream`, an allowed Origin, the
   Owner session, content length (or `X-Nuvyn-Package-Size`), and the
   `X-Nuvyn-Issue-Id` of the foreign-registration finding. Send the specific
   relative `X-Nuvyn-Attachment-Path`, `X-Nuvyn-Package-Password`, and
   `X-Nuvyn-Owner-Password` as URI-encoded headers. Send the independently
   recorded `X-Nuvyn-Trusted-Package-Sha256` and explicitly affirm independent
   provenance with `X-Nuvyn-Trusted-Historical-Source: true`. The server
   authenticates the Owner, streams the evidence into bounded private
   staging, verifies it, and removes the staging on exit; the five-minute,
   session-bound result is a read-only plan for one image.
2. POST to `/api/data-integrity/repair/attachment/backup` using the same
   Owner confirmation fields as the Note backup, without a Git commit SHA.
   Save the verified encrypted repair file separately. It contains the
   complete original registry row, the expected replacement, and its evidence
   identifiers. It does not copy image bytes because this operation does not
   write the file. Keep the independent historical package as well.
3. POST to `/api/data-integrity/repair/attachment/apply` using the Note apply
   confirmation fields, without a Git commit SHA. An active Owner session,
   a fresh password check and re-submission of the exact verified backup are
   required. A write barrier and the Vault lock cover fresh verification. A
   single SQLite transaction updates and verifies only the binding and the
   current physical generation. The Resource ID, file bytes, path, and Note
   references do not change. Retrying an applied or expired plan is refused.

Stop if the reference scan is incomplete, if there are more than 100 matching
references, if any other row uses the target path or Resource ID, or if any
associated recycle-bin record exists (including restored history). Changed
file generation, active references or database evidence invalidate the
preview. v1, partial packages, unpaired instances and unauthenticated backups
are not evidence for this action. The repair backup is not a migration
package and cannot replace either store. There is no automatic rollback
action. Rebind never removes unrelated registrations or guesses an old Vault from a
path digest. Re-run inspection after applying. Any remaining foreign
registrations continue to block complete and partial export.

### Offline verification and recovery of an attachment rebind

Use an offline database and its paired Vault. Supply the saved attachment
repair package and its password. The command reads the password from stdin
(one line). Choose a **new directory** outside the Vault and database directory.

```sh
npx --no-install tsx scripts/recover-attachment-copy.ts /copy/data/nuvyn.db /copy/vault /backup/image.nuvyn-repair /review/restored < /private/repair-password
```

The resulting database copy contains the original registration. The input
database and image files are preserved. Review the copy in isolation. A stale
registration or conflicting trash record blocks recovery. Reversing a rebind
restores the former Vault key and can reintroduce its integrity finding.

## D3 archival removal

Open Settings → Data & maintenance → Data Integrity. Inspect, then open the
cleanup preview. The session owns a five-minute review. Each page lists up
to 50 rows per category. No selection is implicit. Select individual rows,
the visible page, or explicitly select an entire category across pages.
For more than 2,000 records or 1 MiB of plaintext, select fewer pages and
complete each batch with its own fresh plan and saved file. An incomplete
review (including the 5,000-row limit per category) cannot authorize cleanup.

### Eligibility and protected records

Verified obsolete cleanup would require affirmative evidence of invalidation.
No existing evidence source establishes that for an entire foreign registry.
D3 offers **Owner-approved archival removal** only. Absence from the current
Vault, another path hash, age, lack of current references and migration
blockage do not establish that a record has lost its value. Inspect the
original storage and historical backups first. For an existing image with
reliable historical evidence, use the separate rebind protocol above.

A verified pair, History UUID, safe workspace, complete inspection, current
schema, valid SQLite integrity and no pending operations are required. Current
identities, physical matches, shared paths or IDs, trash associations including
restored entries, current references, malformed identities and incomplete
reference coverage cannot be selected for image removal. The reference index
covers current saved sources. It cannot certify offline copies, historical
bodies, unsaved buffers or the contents of missing Notes. No image is deleted.

For missing Notes, check verified Git candidates first. A candidate offers
body restoration. A missing candidate means this check found no verified
source. Search external backups before giving up recovery. Missing parents,
possible moves, ambiguous identities, historical revisions or tombstones,
migration provenance, tag undo dependencies and linked AI sessions prevent
metadata deletion. The existing domain operation records a generation tombstone,
deletes the exact Note and cascades its tag links and derived embedding.
Shared tags and ID-bound visibility remain. The archive contains the original
document fields, visibility and association IDs with tag identities.
Embeddings are derived and can be rebuilt. No Markdown or Git content is written
by cleanup.

### Execution and recovery

All three POST requests below require a valid Owner session and allowed Origin.
The server independently inspects the exact selection at each stage.

1. `/api/data-integrity/cleanup/plan` accepts the review ID and an explicit
   list of row digests. A separate five-minute plan binds the user, session,
   storage generations, pair, History identity, protection checks, exact rows
   and impact. The service retains up to 16 live plans.
2. `/api/data-integrity/cleanup/backup` requires the plan, Owner password,
   explicit consent, paused external writers and a distinct backup password.
   The repair workspace encrypts and independently decrypts the v2 payload
   and compares it byte for byte. Save the returned file and password securely.
   Download alone cannot demonstrate durable storage on the client.
3. `/api/data-integrity/cleanup/apply` requires renewed Owner verification,
   confirmation of the saved archive and its exact bytes. Revalidation runs
   under exclusive maintenance admission and Vault locks. SQLite IMMEDIATE
   protects the batch, exact image field comparisons, Note checks, retained
   registrations, trash and final database checks. Failure rolls back the
   batch. Success consumes the plan. After an interrupted response inspect
   again before planning any further changes.

For offline recovery use a stopped copy of the post-cleanup database with
its paired Vault. Supply a protected password line on stdin. Choose a new
directory outside both storage roots.

```sh
node --import tsx scripts/recover-cleanup-copy.ts /copy/data/nuvyn.db /copy/vault /backup/cleanup.nuvyn-repair /review/restored < /private/backup-password
```

The command supports image-only v1 and mixed v2 archives. It uses the SQLite
backup API, checks pairing and History identity, refuses collisions and
verifies the restored rows and database. For Notes the exact deletion
tombstone, retained tags and visibility must still match. The new database
may report missing bodies again. Never install it over a running instance.
A scoped repair archive cannot replace a migration package or recover files.
Only synthetic fixtures were cleaned during D3 development.

## F1 enrollment boundary

A fresh [pre-enrollment backup](instance-migration.md#f1-pre-enrollment-backup-format)
is for recovery only. It does not prove the historical relationship between
the two stores or make any issue safe to clean. The archived rows and the
subsequent Owner-authorized enrollment must each be checked independently;
cleanup and migration retain their existing independent gates.


The Owner enrollment flow is available only when both stores are genuinely
unpaired. It uses the existing integrity allowlist for its recovery
checkpoint, not the formal migration allowlist. A successful enrollment
refreshes inspection and may enable review and cleanup, but every prior
selection, reference, trash, identity, archive and authorization check still
applies. No Note recovery or resource rebinding is implicit.

## Reviewing remaining findings

An unregistered image exists on disk. Open it in Attachments from the report, check current references and use the existing Trash confirmation only if appropriate. Refresh the catalog if it has changed. An encrypted Diary attachment reported as present but unverified was not decrypted. Neither informational finding alone calls for deletion. See the [artifact matrix](instance-migration.md#recovery-artifacts).
