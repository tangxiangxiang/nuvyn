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

The Settings interface currently supports inspection only. Repair planning,
Owner-confirmed repair, revalidation, recoverable pre-repair backup, applying
repairs, and post-repair verification are not implemented. There are no
automatic cleanup actions or “fix all” operation. In particular, missing
Notes and foreign Vault registrations are preserved for manual investigation.

A clean scan does not prove that the configured Vault and database are the
intended pair. Phase C initializes verified pairing only for fresh roots,
or for a stopped legacy instance compared with a trusted, authenticated
backup. Complete export and overwrite restore require a verified pairing.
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

### Phase D: repair preparation (missing Note body)

The authenticated repair preparation API previews one `document-file-missing`
issue at a time. The plan describes restoring the body at its original
path while keeping the original document ID and metadata. No endpoint in
this checkpoint writes a repaired file, deletes an orphaned row, or
authorizes a future write. Recovery-source discovery and actual restoration
are separate steps.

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
  returns bytes, not proof the client durably saved them. A future apply step
  must enforce its own verified backup, confirmation, and immediate
  revalidation before any write; it must not rely on a successful download
  request as proof.
- A genuinely unpaired legacy instance may prepare this read-only checkpoint;
  mismatched, incomplete or unverifiable pairing does not qualify. This does
  not grant a legacy instance complete export or future repair eligibility.
  There is no new schema, Settings UI, or Migration protocol in this step.
