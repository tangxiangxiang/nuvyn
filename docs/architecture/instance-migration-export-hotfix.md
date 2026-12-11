# Instance migration export hotfix

## Reproduction and confirmed cause

An isolated running Nuvyn instance with a migrated WAL database, an Owner,
a Note and a real Git commit reproduced the reported response on the original
verification-branch implementation: HTTP 500 with `migration-export-failed`.
The configured `NUVYN_MIGRATION_WORK_DIR` did not exist. The capability check
only checked whether the variable was set; the actual export reached
`realpath()` during **preparing**, where Node threw a filesystem **Error**
(`ENOENT`). The generic API fallback dropped that information. Creating the
separate work directory let the same isolated instance export **800,820 bytes**.

A second reproduction through the actual Vite HTTP adapter used persisted Note
metadata, Git history, a Ledger transaction, and a Board material. The fixed
endpoint reported `migration-workspace-unavailable` with a job reference and
logged `preparing / Error / ENOENT`. After the work directory was supplied, the
same running service exported **758,836 bytes**; the header and actual download
sizes matched and an independent full-package verification accepted the file.
A separate opening of its authenticated candidate confirmed the exact Ledger
amount, Board material, Note bytes, and revoked copied sessions. The failure
did not alter the source note or Git commit. Package sizes are fixture results,
not a guaranteed output size.

The second confirmed defect was the UI opening the save picker before the
server did any work. A newly selected file can be created empty even when POST
fails. The old streaming path also treated successful closure as sufficient
without checking received byte count. Both defects are fixed. The failing
request from the Owner provided only the generic code; without its runtime
diagnostic, the Owner's original server-side exception is not independently
confirmed. A 0-byte file is never an instance backup.

## Changes and safety

- `server/migration/routes.ts`, `exportDiagnostics.ts`: structured job/stage
  diagnostics and a session-bound verified download. Known errors are mapped to
  stable codes. Logs contain allowlisted system codes, fixed-language text and
  allowlisted source frame locations, never raw exception text, filesystem
  paths, subprocess output, request headers or business data. The capability
  check reports missing/inaccessible paths before enabling export; a path that
  disappears after the check still produces an explicit error.
- `package.ts`, `inventory.ts`, `envelope.ts`, `shared/instanceMigration.ts`:
  distinguish encryption and verification and share the protocol byte limit.
  No format, KDF, inventory, identity, WAL or archive verification rule is
  relaxed. The output is independently verified before becoming available.
- `SettingsInstanceMigrationSection.vue`, `src/lib/instance-migration.ts`,
  `useI18n.ts`: prepare first, then save from a new user action. A prepared
  package belongs to the creating authenticated session, expires after five
  minutes if unclaimed and is consumed once. Save checks status, media type,
  the expected length and bytes received. Both sinks reject empty, truncated
  and mismatched data. Only a closed file stream is reported as successfully
  written; the small-file fallback is still bounded to 64 MiB and reports
  handoff to the browser rather than claiming durable writes. If a picker has
  already created a new file and saving subsequently fails, the UI warns
  about a possible empty file rather than deleting an unknown destination.
- `online-migration.test.ts`, `instance-migration.test.ts` (browser client),
  `e2e/instance-migration-production.spec.ts`, migration smoke scripts:
  cover the error, scrubbed logs, one-use/session isolation, cleanup,
  successful retry, stream failures and an independent validator. The branch's
  packaged lifecycle regression keeps the legacy Node process directly under
  tini; only the managed deployment uses the restore launcher. The managed
  shutdown now flushes the acceptance response, drains writers, and closes old
  HTTP connections before restart. Repeated browser status checks cannot keep
  the old server alive.

## Validation

- Linux: isolated real production process and real Vite adapter checked.
  Three Chromium tests passed, including the Settings download saved by a real
  browser and accepted by a separate CLI validator.
- Windows: the full Vite HTTP reproduction and verification are wired into the
  existing Windows CI platform job; source-only/unit tests are not counted as
  a Windows browser download.
- Docker: the existing non-root image smoke now exercises two-stage online
  export, byte counting and an independent CLI validator on a separate mount.
  The final Windows and Docker outcome is recorded by the exact branch CI.
- Review and CI: [verification PR #10](https://github.com/tangxiangxiang/nuvyn/pull/10).
  Identify this report's introducing commit with
  `git log --diff-filter=A --format=%H -- docs/architecture/instance-migration-export-hotfix.md`
  and use that commit's pull-request CI, not a previous run.
- No main merge, tag, release, or production change.
