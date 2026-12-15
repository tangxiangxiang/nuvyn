# Phase D1: Pairing Eligibility Decoupling

## What changed

The offline checkpoint path used to depend on migration eligibility,
partial-export confirmation and package validation. This prevented two
stores with an identical, independently trusted history from enrolling if,
for example, the same Note body was missing in both.

- **Ownership:** Stop the instance and acquire both writer leases. Verify the
  trusted digest against the separate checkpoint, then compare the exact
  authoritative file inventory and typed SQLite rows. A digest detects change;
  it cannot prove its own provenance. A digest freshly generated from the
  instance under investigation is not independently trusted evidence.
- **Pairing eligibility:** Reuse the migration storage capture, inventory,
  Git, key, schema, SQLite integrity, foreign-key and transaction checks.
  A separate, fail-closed allowlist accepts confirmed omissions and retained
  legacy Note image registrations. The old key is never used to infer what
  file a foreign row owns. It does not match same-path active or trash entries.
  Current files still pass content and physical-generation checks.
- **Commit and recovery:** Recheck the source inventory and SQLite data version
  before the existing durable pairing intent is written. Pending or conflicting
  state is not overwritten. If interrupted after the durable intent, startup
  resumes the original UUID, not a replacement transaction.
- **Data health:** Keep and report the original findings. CLI output includes
  retained finding codes and counts, not document contents. A current recycle
  row cannot hide another Vault key's registration; a resource identity or
  simultaneous active-file conflict is reported separately.
- **Repair and migration:** Pairing does not restore a body, rebind an attachment,
  delete a row or authorize a repair. Complete and partial eligibility are
  unchanged, confirmed partial exports remain non-restorable, and the
  version-1 package comparison still requires strict package validation.
  No package format or schema change.

## Verification

The regressions use isolated SQLite and Vault fixtures. They cover complete
as well as incomplete checkpoints, including a missing Note plus 1,697
foreign registrations. They assert equal business rows and findings after
pairing and independently check that export stays blocked. Negative cases
cover a changed checkpoint or live store, late filesystem and SQLite changes,
writer ownership, a conflicting identity, an unrecognized schema, corrupted
SQLite, foreign-key violations, unsafe paths and a pending transaction.
Existing process-kill tests verify recovery of the original pairing UUID.

This change does not establish provenance for any actual user's backup or
determine ownership of any foreign registration. No production data was
inspected or changed. No main merge, tag or release is part of this phase.
