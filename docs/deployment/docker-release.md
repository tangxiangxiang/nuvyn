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

Back up both persistent stores before changing the image. Then change only the
`NUVYN_IMAGE` value in `.env` to the next exact release tag:

```dotenv
NUVYN_IMAGE=ghcr.io/tangxiangxiang/nuvyn:0.1.0-alpha.18
```

For Alpha.18, first record the current image tag and digest. Stop the service
and back up the complete Content directory and `nuvyn-data` volume, including
SQLite, WAL/SHM files and attachments. Preserve the matching `.env`, external
secrets and master-key material. Alpha.18 advances the SQLite schema from v56
to v59 through migrations `0057`–`0059`; each migration and its schema-version
update run transactionally. Migration 0057 makes Event end dates nullable for
life periods, migration 0058 safely removes the Events-only attachment store,
and migration 0059 adds Ledger transaction-recovery metadata and indexes.

The Ledger recycle-bin service purges eligible soft-deleted transactions after
30 days, checking once at startup and every 24 hours. Historical rows use their
original deletion time, so expired rows that pass safety checks may be
permanently removed at the first Alpha.18 startup. Permanent deletion cannot
be undone. A database already at v57 with Events attachment records will fail
closed at migration 0058; use the v57 application to export and clean those
records before retrying the upgrade.

Apply the upgrade without a source checkout, npm install, or Docker build:

```bash
docker compose --env-file .env -f compose.production.yml pull
docker compose --env-file .env -f compose.production.yml up -d
docker compose --env-file .env -f compose.production.yml ps
curl --fail http://127.0.0.1:3000/api/health
docker compose --env-file .env -f compose.production.yml logs --tail=200 nuvyn
```

Review container logs and the health status before treating the upgrade as
complete. The named `nuvyn-data` volume and the content bind mount are reused.

## Rollback

Do not assume that changing only the image tag is a safe rollback after a
database migration or recycle-bin cleanup. For an Alpha.18 rollback, stop
Nuvyn and restore the matching pre-upgrade Content directory, `nuvyn-data`
volume and key material from the backup. Then set the previous image tag in
`.env`:

```dotenv
NUVYN_IMAGE=ghcr.io/tangxiangxiang/nuvyn:0.1.0-alpha.17
```

```bash
docker compose --env-file .env -f compose.production.yml pull
docker compose --env-file .env -f compose.production.yml up -d
```

Start the previous image only after restoring the matching backup. Keep the
pre-upgrade image digest and backup together so the database, Content and key
material return to the same point in time.

## Backup Before Upgrade

Back up both of these assets:

1. `/opt/nuvyn/content`, including hidden files, the vault `.git` history, and
   `.nuvyn` state.
2. The complete `nuvyn-data` named volume, including SQLite, WAL/SHM files,
   and the managed master-key file.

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
that secret separately as part of the host's secret-backup policy; never place
it in Git.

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
