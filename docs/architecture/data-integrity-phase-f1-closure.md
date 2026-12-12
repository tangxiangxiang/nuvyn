# Phase F1: Owner enrollment and migration verification

**Status:** isolated production HTTP workflow validated; browser CI and the
Owner's actual Mac instance remain acceptance gates. This report does not
represent a repair or enrollment of real user data.

## Baseline and files

- Validation branch: `verify/instance-migration-phase1a`, draft PR #10.
- Enrollment implementation base: `4ba980f6458dffdf4b695fb908ebc1557bf7ddc5`,
  the isolated backup foundation. CI #568 passed 16/16.
- The exact implementation SHA is the Git commit introducing this report.
- Enrollment service: `server/migration/ownerEnrollment.ts`, authenticated
  route: `server/routes/ownerEnrollment.ts`. Pairing and migration version
  checks remain in their existing modules; the pre-enrollment archive
  implementation is retained from the backup foundation.
- Settings entry and modal: `SettingsDataIntegritySection.vue`,
  `StorageEnrollmentDialog.vue`. Download validation reuses the migration
  byte-count and streaming saver.

## Real local instance

No Mac executor was connected during this change. Its current Vault, SQLite,
integrity counts, and historical-evidence availability were not inspected
again. The previously reported counts are not current results or an
authorization. No original instances or NAS were changed. Any enrollment,
cleanup or replacement of the real instance requires separate approval.

## Trust and recovery

- `new-instance`: association of newly initialized stores.
- `verified-backup`: independent historical evidence, unchanged.
- `owner-enrolled`: explicit present-day association only. No claim about
  prior attachment ownership or the health of business records.
- Only a genuinely unpaired instance can prepare or apply. The serving
  process holds both lifetime leases. A verified encrypted backup is
  required; applying requires the same Owner session, fresh password
  authentication, the exact saved ciphertext, affirmative consent and
  paused external writing. The recheck compares source roots, SQLite file
  generation, portable entry hashes, and typed SQLite rows under the write
  barrier and Vault structure lock. A stale or mismatched plan fails closed.
- Durable enrollment uses the existing journal. Real subprocess kill tests
  exercise both journal-committed and Vault-published interruptions;
  startup finishes the same ID with its original origin.
- Cleanup is independently authorized after enrollment. Identity, references,
  trash, historical recovery and archive gates are unchanged; enrollment
  neither deletes records nor authorizes attachment rebinding.
- A complete Owner-enrolled archive uses migration v5; partial uses v6 and
  remains ineligible for replacement. The older versions reject a rewritten
  Owner origin. The omission allowlist and historical rebind evidence rules
  are unchanged. Independent restore preserves the original origin.

## Isolated acceptance evidence

Used the production server with a disposable, synthetic Vault and SQLite
database, real HTTP authentication and two seeded blockers. No private
instance or old Vault directory was copied.

| Check | Observed |
| --- | --- |
| Pairing | unpaired → owner-enrolled |
| Initial issues targeted | 1 missing Note body, 1 old image registration |
| Verified encrypted pre-enrollment backup | 750,644 bytes |
| Pre-enrollment recovery | Restaged the original unpaired state, both document rows and the old image row |
| Cleanup preview and apply | 2 eligible, 0 protected in this synthetic batch, 2 removed with explicit consent |
| Cleanup archive recovery | 910-byte archive restored both rows into a separate DB copy |
| Export after cleanup | 751,668 bytes, complete v5, independent validator accepted |
| Isolated restore | Verified the same Owner-enrolled pairing and the retained document |
| Original witness file | Body unchanged in the synthetic source |

Additional HTTP negative tests reject the wrong password/session, lack of a
saved-backup confirmation, changed backup bytes and a Note that reappears
after the backup. The unmodified source remains unpaired on each refusal.
An unresolved foreign registration continues to block both migration modes.

## Test scope and remaining checks

- Focused migration, pairing, route, Settings and download checks passed;
  the final impacted pairing and enrollment run passed 22/22.
- Frontend/server type checks and Vite production build passed.
- Desktop light and 430px dark browser tests are in the existing production
  Playwright spec. The local browser launcher could not find its Chromium
  executable, so these assertions are pending GitHub CI, not recorded as
  passing here.
- The browser fallback uses the existing 64 MiB cap. A browser with native
  file saving streams larger backups without buffering the full archive.
- All verification uses existing pairing, backup, archive, and maintenance
  infrastructure. No second permission system, new DB table, timer, or
  default repair path. Settings changes are scoped to Data Integrity.
