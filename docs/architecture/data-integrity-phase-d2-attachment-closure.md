# Phase D2: verified Note attachment rebinding

This stage is limited to moving the registration of one **active Note image**
from a proven historical Vault key to the current key. It does not perform
historical cleanup or repair an actual user instance.

## Baseline and behavior

- Verification baseline: `eb8eb46ddf22ccd0503d6fa54a48a993727b25bd`. Phase D1 Actions run 557 passed all 16 jobs.
- Pairing eligibility answers whether SQLite and Vault belong together. It is
  not evidence of the ownership of every historical row. The D1 attachment
  false-negative fix and migration qualification stay unchanged.
- An independently trusted v3 complete package from the original Vault
  location must match the current stable pair and History UUID. It must
  contain the same original active registration and the exact registered
  bytes. Neither the stored path key nor a matching current file can
  independently establish original ownership.
- The API validates the package using the existing bounded stream receiver,
  private workspace, and complete-package verifier. It retains only the
  scoped plan and the evidence needed to recheck it, not the uploaded
  package. A package SHA-256 verifies the bytes received, not historical
  provenance. The Owner must know that provenance independently.
- Preview, scoped encrypted backup, and apply are separate actions. The
  Owner session and request Origin are verified, and backup and apply require
  fresh password checks. Only the exact backup returned for the selected
  plan is accepted. It records the complete original and expected replacement
  rows. Resource bytes, path, ID and references are not changed.
- The application write barrier and Vault mutation lock protect late checks.
  A SQLite transaction updates the key and physical generation, verifies the
  new row and absence of the old row, or rolls back. There is no second store
  write and thus no new cross-store journal. Verified owner evidence and a
  usable pairing remain distinct from authorization to apply this plan.

## Files and scope

- `server/dataRepairAttachment.ts`: scoped evidence, plans, reference and physical
  checks, and SQLite mutation.
- `server/dataRepairBackup.ts`: reuse the same bounded, encrypted, verified
  backup mechanism from Note-body repair.
- `server/dataRepair.ts`, `server/routes/dataRepair.ts`,
  `server/auth/middleware.ts`, `server/migration/barrier.ts`,
  `shared/dataIntegrity.ts`: existing repair/auth/maintenance integration
  and typed routes, with the settings UI unchanged.
- `server/__tests__/dataRepairAttachment.test.ts`: real isolated package,
  real HTTP Owner/Origin boundary and re-export validation.
- `docs/architecture/data-integrity.md`: API, prerequisites and limits.

No database schema, package protocol, eligibility check, trash semantics, or
foreign cleanup policy was added or relaxed. No deployment or real user
storage operation was performed.

## Verification

- 39 focused tests passed across the new attachment tests and existing
  Note-body repair and integrity suites.
- A complete v3 package was independently verified before relocation. The real
  authenticated API generated and opened a scoped encrypted backup, updated the
  single row, preserved the Resource ID and reference, and exported a non-empty
  v3 package that passed independent verification again.
- In a combined fixture, an unrelated foreign registration survived the
  operation unchanged and continued blocking both complete and partial export.
  The negative cases cover insufficient provenance, corrupt/truncated or
  unauthenticated evidence, a conflicting registration, a competing workspace
  lease, pending work and recycle history, changed active references, replaced
  file generation, and confirmation without a verified backup.

## Known limits

- One active Note image per plan; no attachments in the recycle bin, Board or
  Diary, no bulk operation, and no new Settings UI.
- Unpaired instances, v1 packages, partial packages, incomplete reference
  coverage or over 100 matching references, missing bytes, or conflicting rows
  are refused. No evidence-based determination is made about the Owner's
  previously reported 1,697 records. With no prior independent item-level
  evidence they remain untouched and retain their existing migration effect.
- Keep the encrypted scoped backup and the independently trusted source
  package. There is no automatic inverse operation or standalone restore from
  the scoped backup. External writers must be paused; the service barrier
  cannot prevent another program from editing the filesystem.

### Commit-stage validation

Client/server type checking, brand audit, and the production build passed.
The full local unit group reported 6,952 passed, 9 skipped, and two failed
folder-crash cases. Both were reproduced from the unchanged `eb8eb46`
baseline: the local sandbox rejected the `tsx` child-process socket with
`listen EPERM` before reaching the crash marker. No tests, timeouts, or
sandbox-related assertions were changed. GitHub Actions must validate this
branch on the project runners.
The history integration group passed 185/185. The recovery group reported
195 passed and 34 process-crash cases stopped at the same child socket
restriction, before the expected markers. Platform and container acceptance
are delegated to the verification-branch CI, not described as local passes.
