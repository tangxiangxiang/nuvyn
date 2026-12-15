# Backup and Restore

Nuvyn server persistence spans the vault, the data directory, and any externally managed master key. Browser drafts are a separate local recovery layer and cannot be captured by a normal server backup.

| Data | Default location | Backup requirement |
| --- | --- | --- |
| Markdown notes | `src/content/**/*.md` | Required. |
| Vault versions and identity | `src/content/.git/`, `src/content/.nuvyn/`, vault dotfiles | Required if History must survive. |
| SQLite metadata, AI data, Authentication v1 state, and Ledger financial state | `data/nuvyn.db` plus active WAL/SHM files | Required for titles, summaries, tags, document IDs, migration records, `users`, `auth_instance`, `auth_sessions`, AI settings, encrypted credentials, sessions, messages, and Ledger settings, accounts, categories, transactions, idempotency, exclusion, revision and recovery metadata. |
| Diary private attachment ciphertext | `data/diary-attachments/` (Docker: `/app/data/diary-attachments/` in the `nuvyn-data` volume) | Required alongside SQLite. Copy this directory together with the database and active WAL/SHM files at one consistent point; neither side can restore the attachment relation alone. |
| Board assets | `data/assets/` (Docker: `/app/data/assets/` in the `nuvyn-data` volume) | Required with the Board rows and references in SQLite. Pending Board cleanup journal rows must be reconciled before a complete migration package can be created. |
| Note attachment images and recycle-bin files | The configured Vault's `attachments/images/` and `.nuvyn/attachment-trash/` | Back up with SQLite identity/recycle-bin rows. A registration under a different Vault key is not proof that its image is deleted or safe to remove. |
| Nuvyn master key | `data/.nuvyn-master-key` or an external environment/secret file | Required to decrypt stored AI credentials and to unwrap the Diary DEK in Standard Mode. |
| Unsaved drafts | Browser IndexedDB `nuvyn-draft-recovery` | Browser-local; not included in server or Docker backups. |

A complete server backup includes the full vault, the full data directory (including `diary-attachments/`), and the master key when it is managed outside `data/`.

Settings → Data Integrity can inspect cross-store records without repairing or
deleting them. A clean report is not proof that a legacy SQLite database and
Vault are the original pair; verify that relationship from a matched local
backup or deployment history before migration. See
[Data Integrity](../architecture/data-integrity.md).

Ledger has no separate database and does not store financial records in
Markdown. Its server-owned structured state shares the SQLite database with
metadata, authentication, and AI. The `ledger_idempotency` table is
create-mutation retry-safety state: it is not a financial business record, but
it must be backed up and restored together with the Ledger business rows. Do
not clear it as a normal restore step, or a response-loss retry could execute a
mutation a second time.

## Authentication State

Authentication v1 state is part of the same SQLite database:

- `users` stores the single owner's canonical username, password hash, disabled flag, and timestamps.
- `auth_instance` stores the singleton owner relationship for this Nuvyn instance.
- `auth_sessions` stores session metadata and token hashes, never raw session tokens.

A database backup therefore includes owner metadata and may include sessions
that are still within their fixed 7-day lifetime. The setup token is not part
of the database backup: an explicit `NUVYN_SETUP_TOKEN` belongs in the
operator's secret management, while a generated fallback exists only in the
process memory that created it and is not recoverable from SQLite.

Treat a restore from an untrusted, shared, older, or incident-affected backup
as an authentication event. Set `NUVYN_AUTH_REVOKE_SESSIONS_ON_START=1` for
the first startup after the restore, then return it to `0` for normal restarts.
This revokes restored sessions before requests are accepted; do not recommend
editing `auth_sessions`, `users`, or `auth_instance` directly.

In fallback mode, `data/nuvyn.db` and `data/.nuvyn-master-key` are a recovery
pair and must be backed up and restored together. Restoring only SQLite leaves
AI credentials encrypted with that fallback key unreadable and makes a
Standard Mode Diary unavailable. Nuvyn does not create a replacement key or
rewrite existing ciphertext. Restore the original key; do not initialize a
replacement while encrypted data still depends on it.

Schema migration `0061_diary_access_modes.sql` is forward-only. Do not treat an
older application image as a safe in-place rollback after it has run. To return
to a pre-migration release, stop Nuvyn and restore the matching pre-upgrade
SQLite/WAL state, vault and master-key backup together. Changing Diary access mode replaces the active DEK envelope and revokes live capabilities. Existing backups and historical SQLite WAL pages may still contain an earlier envelope. Restrict access to those files and the matching key material.

## Consistency Rule

Stop Nuvyn before copying `data/` and the vault. This closes SQLite cleanly and prevents a document mutation from spanning the two backup copies.

Starting with Alpha.18, Ledger permanently deletes eligible soft-deleted
transactions after 30 days. The service checks for expired records on startup
and every 24 hours; historical soft-deleted rows use their original deletion
time, so some may be permanently removed during the first startup after an
upgrade. Take and verify the matched pre-upgrade Content and `nuvyn-data`
backup before starting the new image. An image-only rollback cannot restore
purged transactions or reverse the database migration.

Before upgrading to a release with unified Diary plans, make a matched backup
of the SQLite data directory and the complete encrypted vault while the service
is stopped. Check that both copies are present before confirming the backup in
the Diary migration prompt. The prompt records your confirmation only. A code
rollback does not undo migrated Markdown. To roll back data, preserve later edits
separately and restore both stores from the same pre-upgrade snapshot.

If zero-downtime backups are required, use a filesystem snapshot that covers
both stores at the same point in time and a SQLite-aware backup process. A
plain live copy of only `nuvyn.db` can miss Ledger or other data still in the
WAL. The WAL and SHM files belong to the same SQLite consistency boundary;
prefer stopping Nuvyn or using a SQLite-aware backup rather than copying only
the main database file.

## Docker Backup

From the repository directory:

```bash
docker compose stop nuvyn
mkdir -p backups/data backups/vault
docker cp nuvyn:/app/data/. backups/data/
rsync -a src/content/ backups/vault/
docker compose start nuvyn
```

On systems without `rsync`, use an archive tool that includes hidden files. Confirm that `backups/vault/.git/` and `backups/vault/.nuvyn/` exist when those features have been initialized.

The `backups/data/` copy includes the auto-managed master key. If `NUVYN_MASTER_KEY` / `NUVYN_MASTER_KEY_FILE` is used instead, back up that secret separately in a protected secret store. This key is needed for Standard Mode Diary access as well as encrypted AI credentials.

## Bare-Metal Backup

Stop the service manager, then copy both configured locations recursively:

```bash
rsync -a /path/to/vault/ /path/to/backup/vault/
rsync -a /path/to/nuvyn/data/ /path/to/backup/data/
```

Store the external master key separately if it is not under `data/`.

## Restore Order

1. Stop Nuvyn.
2. Restore the complete vault, including hidden `.git/` and `.nuvyn/` content.
3. Restore the complete `data/` directory or Docker volume contents, not only `nuvyn.db`.
4. Restore the same external master key configuration used when the AI credentials were encrypted or a Standard Mode Diary was configured.
5. Ensure the runtime user can read and write the restored paths.
6. If the restore should force reauthentication, set `NUVYN_AUTH_REVOKE_SESSIONS_ON_START=1` before starting Nuvyn.
7. Start Nuvyn and inspect startup logs; reset the flag to `0` after the one-shot invalidation has run.
8. Verify `/api/health`, authenticate the owner, open representative notes, check tags and properties, inspect History, and test AI settings without replacing the key.
9. If Ledger has been initialized, use the authenticated owner boundary to verify `GET /api/ledger/settings`, `GET /api/ledger/accounts`, `GET /api/ledger/overview`, and `GET /api/ledger/transactions?limit=1`. These checks verify that Ledger settings, entities, financial records, current projections, and read APIs are available; Ledger UI is not required for restore verification.

For Docker, one restore method that preserves the existing named volume is:

```bash
docker compose stop nuvyn
docker compose run --rm --no-deps -v "$PWD/backups/data:/restore:ro" nuvyn \
  sh -c 'find /app/data -mindepth 1 -delete && cp -a /restore/. /app/data/'
rsync -a --delete backups/vault/ src/content/
docker compose up -d
```

The `--delete` flag makes the restored vault match the backup and removes newer files, so review both paths carefully before running it. Restore to a separate test directory first when the backup has not been verified recently.

## Partial Restore Consequences

- Markdown without SQLite retains note bodies but loses current database-owned titles, summaries, tags, stable IDs, AI settings, and conversations. Startup will reconstruct fallback metadata, not the missing application state.
- A vault-only restore cannot restore Ledger Settings, Accounts, Categories, Transactions, current projections, or idempotency replay state.
- A SQLite restore includes Ledger rows and replay state, but restoring it without the matching vault can still leave the document side of the Nuvyn instance inconsistent.
- SQLite without the matching vault contains metadata identities for missing files and is not a useful document restore.
- SQLite without the matching master key preserves encrypted credentials and Standard Mode Diary data but cannot decrypt or access them. Restore the original key. Nuvyn does not clear or replace it during a failed read.
- If the original key cannot be recovered, Settings can explicitly forget one provider credential at a time. This destructive action removes only the selected encrypted row; it does not decrypt, rewrite, or remove the other provider's row or the master-key file. A new fallback key can be created only when no remaining encrypted credentials or Standard Mode Diary depend on the missing key. Restore the original key if Standard Mode Diary exists, even when all AI credentials have been removed.
- Vault files without `.git/` lose History even though current Markdown remains.
- Clearing browser storage loses unsaved recovery drafts but does not delete server-saved notes.
- Restoring only `data/nuvyn.db` can restore owner/session metadata without the vault; restoring a backup without the matching database can lose authentication state. Restore the complete instance stores together.


## Internal offline package export

Follow the [migration guide](../user-guide/instance-migration.md) for supported
replacement workflows. Keep a separate manual backup. Never unpack archives
directly over production volumes.

After stopping the application and all external writers to the Vault and
Data, and preventing automatic restart during capture, run from the same
version of Nuvyn against explicitly named source roots:

```sh
npm run migration:offline -- export --offline-confirmed \
  --vault /path/to/vault --data /path/to/data \
  --staging /path/to/private-staging --output /path/to/private-output/fixture.nuvyn \
  --source-key fallback
npm run migration:offline -- verify \
  --input /path/to/private-output/fixture.nuvyn --staging /path/to/private-staging
```

Choose the effective key source explicitly: `fallback` for the source Data
key file; `file --master-key-file <path>` for the actual external secret file;
or `environment` only when the CLI receives the exact source
`NUVYN_MASTER_KEY` through a trusted secret injection mechanism. Do not
source an entire deployment environment just to export. The package password
is prompted without echo. For fixture automation, `--password-stdin`
accepts one bounded line from a protected input stream, not an argument or
environment variable. Do not use real passwords in shell commands, examples,
or logs. See [the architecture](../architecture/instance-migration.md) for
format limitations, staging and compatibility.


## Online migration workspace

Standard Compose and local Vite provide a dedicated workspace without user
configuration. It is temporary staging, not a backup destination; the
downloaded encrypted package is the artifact to retain. Allocate enough
private, preferably encrypted disk space for snapshots and validation copies.
Failed or interrupted exports only have their reserved transfer job cleaned
on failure or recovery; do not erase the migration volume indiscriminately.
For managed restore the volume also holds the durable restore-control state.

## Pre-enrollment checkpoint

Use a trusted offline machine with the matching Nuvyn checkout and dependencies. Keep the original backup unchanged. Create a private parent on encrypted local storage with enough space. The final staging path must not exist. Set Vault and Data arguments to the actual protected paths if different from this checkout. Never use a live storage tree for staging.

```sh
npm run migration:offline -- stage-enrollment-backup \
  --input /backup/checkpoint.nuvyn-enrollment-backup \
  --vault /srv/nuvyn/vault --data /srv/nuvyn/data \
  --staging /private-review/new-copy --isolated-staging-confirmed
```

Enter the independent backup password at the hidden prompt. The command authenticates and checks inventory, SQLite, history, unpaired status and declared findings before reporting the candidate directory. Inspect only this copy offline. Treat it as sensitive, including runtime credentials. Retained anomalies and different physical file identities require review. Do not copy individual files back, edit markers or start this candidate as production. For operational rollback stop writers and use a separately verified consistent pre-change backup of both stores and key under the normal recovery procedure. If only this checkpoint exists, keep the instance intact and request supervised recovery. There is no automatic installation or online undo.
