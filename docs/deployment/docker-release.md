# Docker Release Deployment

Nuvyn release images are published to GitHub Container Registry (GHCR):

```text
ghcr.io/tangxiangxiang/nuvyn:<version>
```

The release workflow runs only for a valid `vMAJOR.MINOR.PATCH` tag (with an
optional prerelease), verifies that the tagged commit is on `main`, runs the
packaged Docker smoke tests, and publishes `linux/amd64` and `linux/arm64`
images. It also publishes a `sha-<short-sha>` tag. Stable SemVer releases may
update `latest`; prereleases never do.

The release workflow checks ancestry, requires all four [CI workflows](../development/ci.md)
and all 18 required jobs to have succeeded on the exact tagged commit's
`main` push, then runs packaged Compose, authentication, and Vault-writer checks.
The packaged Note/Folder Bundle recovery suite runs in CI Platform and Docker.
Before tagging, verify the same complete CI results; a green PR result or a
green result for another commit is not sufficient. The publication gate
fails closed when required evidence is missing or unsuccessful.

Production hosts use [`compose.production.yml`](../../compose.production.yml)
and do not need the Nuvyn source tree, Node.js, npm, or a Docker build toolchain.
The production Compose file requires `NUVYN_IMAGE`; it never silently falls
back to `latest`.

## Persistent Volume Isolation

The default persistent Docker volume is `nuvyn-data`, preserving the normal
single-instance production behavior. Compose accepts `NUVYN_DATA_VOLUME` as an
override for staging, smoke tests, and parallel instances; those environments
must use a distinct volume name (for example, `nuvyn-alpha1-smoke-data`) and
must never reuse the production volume.

## First Deploy

Create a small deployment directory and place the tracked production Compose
file and a copied, untracked `.env` there:

```bash
sudo mkdir -p /opt/nuvyn/content
cd /opt/nuvyn

cp /path/to/compose.production.yml .
cp /path/to/deploy/.env.example .env
```

Edit `.env` and set the release image, browser-facing origin, and any explicit
setup or master-key secrets. Do not commit or paste the real `.env` into the
source repository. On Linux hosts, make the content directory writable by the
container user:

```bash
sudo chown -R 1000:1000 /opt/nuvyn/content
```

If the GHCR package is private, authenticate the Docker client using the
operator's registry credentials before pulling. Do not put a registry token in
`.env` or in this repository.

```bash
docker compose -f compose.production.yml pull
docker compose -f compose.production.yml up -d
docker compose -f compose.production.yml ps
curl --fail http://127.0.0.1:3000/api/health
```

Adjust the health URL when `NUVYN_BIND_ADDRESS` or `NUVYN_PORT` is changed.
The application still listens inside the container on `0.0.0.0:3000`.

## Upgrade

These instructions cover upgrading from Alpha.22 to Alpha.23. Record the
current image tag, digest, and database schema version, then stop Nuvyn and
make a consistent backup. Set only `NUVYN_IMAGE` in the existing `.env`:

```dotenv
NUVYN_IMAGE=ghcr.io/tangxiangxiang/nuvyn:0.1.0-alpha.23
```

The SQLite schema advances from v65 to v66 through
`server/migrations/0066_note_visibility.sql`. The migration adds tables for
hidden Note and folder visibility preferences. It does not rewrite or delete
existing Notes, Ledger transactions, or other workspace data, and it is
applied automatically in migration order. No manual Vault conversion is
required. Keep the existing production Compose file, Content bind mount,
named `nuvyn-data` volume (or its configured equivalent), authentication
settings, and matching master-key configuration.

Before starting the new image, stop Nuvyn and back up the complete Content/Vault
directory, including its `.git` history and hidden state, and the complete
`nuvyn-data` volume. The volume backup must include SQLite and active WAL/SHM
files, Diary attachments, Board assets and all other persisted resources. Keep
`data/.nuvyn-master-key`, or the matching externally supplied master key,
with that same backup set. Preserve the existing `.env` and other deployment
configuration separately. Do not treat a SQLite-only copy as a complete
backup. See [Backup Before Upgrade](#backup-before-upgrade) for a consistent
stop-and-copy procedure.

Apply the upgrade without a source checkout, npm install, or Docker build:

```bash
docker compose --env-file .env -f compose.production.yml pull
docker compose --env-file .env -f compose.production.yml up -d
docker compose --env-file .env -f compose.production.yml ps
curl --fail http://127.0.0.1:3000/api/health
docker compose --env-file .env -f compose.production.yml logs --tail=200 nuvyn
```

Review the container logs and health status. Sign in and check that a Note
opens, Diary opens according to its configured access mode (existing
password-protected Diaries retain their password), historical Diary entries
and attachments are accessible, and existing Ledger transactions and Board
canvases and assets open. Verify the running version and Home entry, deep links and mobile Home entry. Reuse
the same named data volume and Content bind mount.

## Rollback

Alpha.22 uses schema v65 and Alpha.23 migrates the database to v66. Do not
attempt to roll back by changing only the image tag. Stop Alpha.23, preserve
any logs and affected data needed for diagnosis, then restore the matching
pre-upgrade Content/Vault, complete data volume, and key and deployment
configuration backup as a set. Pin the recorded Alpha.22 image and digest.
For example, the version tag is:

```dotenv
NUVYN_IMAGE=ghcr.io/tangxiangxiang/nuvyn:0.1.0-alpha.22
```

After restoring the backup and setting the recorded image, pull and start
with the same Compose project, then verify health, sign-in and restored data.
The release process does not run the NAS upgrade or rollback.

### Older versions migrating to v65

Alpha.21 advances the SQLite schema from v61 to v65 through migrations
`0062_ai_profile_reasoning_effort.sql`, `0063_note_batch_journal.sql`,
`0064_note_import.sql` and `0065_note_bundle_origin.sql`. They add AI profile
reasoning configuration, durable Note batch and import recovery records,
idempotency receipts, and a nullable Note Bundle origin field. Existing Notes,
attachments, Diary records, Ledger transactions and balances, Board assets and
history are retained. The normal migration runner applies migrations in order
and records the schema version with each migration. Schema v65 requires a
forward upgrade path.

For the historical Alpha.20 → Alpha.21 upgrade, the image tag is
`ghcr.io/tangxiangxiang/nuvyn:0.1.0-alpha.21`. Do not start Alpha.20 against
a database already migrated to v65. To return to Alpha.20, stop Nuvyn,
restore the matching pre-upgrade Content, entire data volume, keys and
configuration, and start the recorded Alpha.20 image and digest
(`ghcr.io/tangxiangxiang/nuvyn:0.1.0-alpha.20` is the version tag).
Switching only the image tag is not a safe rollback.

## Backup Before Upgrade

Back up both of these assets:

1. `/opt/nuvyn/content`, including hidden files, the vault `.git` history, and
   `.nuvyn` state.
2. The complete `nuvyn-data` named volume, including SQLite, WAL/SHM files,
   Diary attachments, Board assets and other persisted resources, plus the
   managed `data/.nuvyn-master-key` file.

For a consistent backup, stop Nuvyn first. Stopping the Compose service does
not delete the named volume:

```bash
cd /opt/nuvyn
docker compose -f compose.production.yml down

mkdir -p backups
tar czf "backups/nuvyn-content-$(date +%F-%H%M%S).tgz" -C content .
docker run --rm \
  -v nuvyn-data:/source:ro \
  -v "$PWD/backups:/backup" \
  alpine tar czf "/backup/nuvyn-data-$(date +%F-%H%M%S).tgz" -C /source .

docker compose -f compose.production.yml up -d
```

Do not copy only `nuvyn.db` while SQLite is live. Keep the content and volume
archives from the same stopped point in time. If `NUVYN_MASTER_KEY` or
`NUVYN_MASTER_KEY_FILE` is supplied from an external secret store, preserve
that exact secret separately as part of the host's secret-backup policy; never
place it in Git. Preserve the matching deployment configuration and do not
expose credentials while preparing or validating the backup.

## AI Profile schema upgrade (0039)

Versions with named AI profiles add `ai_profiles` and import legacy provider slots
transactionally during initialization. Review [AI Profile security and recovery](security.md#ai-profile-upgrade-and-recovery)
before upgrading. Back up a consistent SQLite volume (including WAL/SHM), Vault
with `.git`/hidden state, and the matching master-key configuration/file.

After upgrading, verify every imported configuration name, protocol, Base URL,
model and original default. Test each intended configuration manually, verify
old conversations, then add a same-protocol profile and confirm it does not
change the default until explicitly activated. Browser tests use fixture keys
and never establish that a real MiniMax/Agnes account is reachable.

Older images cannot interpret new Profiles. A safe rollback restores the
pre-upgrade database and matching Vault/key backup; switching only the image
is insufficient. This development task performs no NAS deployment or migration.


### Migration workspace on older deployments

Use the updated standard Compose file to attach the new `nuvyn-migration`
named volume at `/app/migration`, then recreate the service normally. Preserve
the same Compose project name, existing Vault/Data mounts, keys and storage
layout; do not run `down -v` or opt an existing pair into managed layout.
Updating only the image cannot add the missing volume. If you already mount
a custom workspace, keep the writable mount and its matching
`NUVYN_MIGRATION_WORK_DIR` override. See [configuration](configuration.md#instance-migration-storage).
