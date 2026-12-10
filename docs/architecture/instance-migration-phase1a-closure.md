# Instance Migration Phase 1A verification record

**State: candidate for validation.** This record does not certify a restore,
a production export, or a frozen migration format.

## Baseline and coverage

Audit baseline: `6425e29b06cc587d30419ec4e5c4edd44b656eac`, SQLite schema
66. The complete table classification is executable in
[`server/migration/database.ts`](../../server/migration/database.ts), with 59
non-internal tables plus the preserved SQLite sequence information. Storage
roots, classified exclusions, and explicitly deferred destination operations
are described in [Instance Migration](instance-migration.md).

Key changes: `server/migration/` implements controlled capture,
SQLite backup, package creation, authenticated decryption and validation.
`server/vaultWriterOwnership.ts`, `server/prod.ts` and
`server/vite-plugin.ts` add paired Vault/Data startup ownership.
`server/ai/settings.ts` shares a read-only compatibility check without
checking or creating credentials from the verifier's environment.
`server/__tests__/instance-migration.test.ts` exercises isolated instances;
`scripts/migration-docker-smoke.sh` and the Docker CI job cover deployment
constraints. Package changes add the streaming TAR dependency and CLI.

## Local evidence

- Eleven targeted tests passed in Linux/Node 24: actual authority rows
  (including exact-integer Ledger values), private Diary ciphertext in both
  modes, Git history, original keys, attachment trash and protected
  generations, WAL with an uncommitted child-process transaction, wrong
  password, authentication failures, cancelled/failed cleanup, unsafe
  archive paths, and unresolved external Git or cross-store states. An
  additional real startup/shutdown test reproduces the dev/prod close-listener
  and signal-handler concurrency boundary under a Linux mount namespace (UID 1000, read-only root, separate stores, tmpfs /tmp). This did not run Docker.
- Source DB bytes and authoritative row values were compared in synthetic
  fixtures. Login revocation is confined to the snapshot. No production
  source, key, mount or credential was used.
- 1 GiB synthetic file, 1,074,539,060-byte encrypted package; Linux export
  including its own validation: 16.664 seconds, peak RSS 251,624 KiB,
  sampled staging allocation 2,147,074,048 bytes. Independent verification:
  3.862 seconds, peak RSS 188,748 KiB, sampled staging 2,143,625,216 bytes.
  Staging numbers exclude the encrypted output directory. These are
  repeatable scale checks on a local synthetic file, not performance claims
  for NAS, Windows, or real multivolume datasets.
- TypeScript typecheck, brand audit, and production build passed locally.
  A full local unit attempt failed in two unrelated recovery child processes
  when the environment rejected their tsx IPC sockets; no assertions or
  timeouts were changed to hide that. GitHub Actions is the full-suite gate.

## Remaining gates and later phases

An actual production-image Docker smoke and full CI result for the candidate
must be checked before promotion. This Git-hosted document is part of the
candidate commit; the exact SHA and CI run are reported from GitHub
independently rather than embedding a self-referential commit hash.

Protocol freezing, hostile concurrent-host writers, Windows ACL deployment,
and recovery from abruptly terminated export jobs require separate
operational review. Temporary remnants are never automatically reclaimed
by wildcard. The validator does not publish or apply restored data.
Phase 1B needs an online barrier that includes GET side effects and writes
continuing after HTTP responses. Phase 2 needs target identity rebinding,
transactional restore/rollback, key override prevention and real restore
verification. No online route, restore command, release or tag is part of
this candidate.
