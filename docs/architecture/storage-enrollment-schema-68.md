# Schema 68: Ledger icon default and storage enrollment

An existing v67 database can retain the original five-icon default of
`ledger_settings.account_icon_available_json` while other v67 installations
have the canonical fourteen-icon default. Enrollment validates its SQLite
snapshot before issuing a backup. The exact DDL difference was therefore
reported as HTTP 409 `database-structure-mismatch`, even when the database
passed SQLite's independent integrity and foreign-key checks.

- Migration 68 recognizes only the canonical v67 DDL or the exact historical
  five-icon variant. For the former it advances the version without rebuilding.
  For the latter it replaces the singleton table inside the migration
  transaction. It copies all existing values (including implicit five-icon
  values) before changing the default and re-creates the original triggers
  after copying. It does not replay Ledger revision events.
- The final DDL must have the same exact canonical fingerprint. Other layout
  differences still block. No migration or package operation automatically
  creates pairing, repairs missing data, or relaxes the eligibility checks.
- Canonical v67 migration packages and pre-enrollment backups remain verifiable
  and stageable under their recorded schema version; unpacking does not rewrite
  a backup's SQLite database to v68. The package schema version must match the
  SQLite version. A normally started, restored instance upgrades at startup.
  The five-icon layout is not accepted as package input.
- Take a consistent, stopped-instance backup of both Vault and Data before
  updating a real instance. If rolling back after the upgrade, restore both
  from that checkpoint with the matching old application version; downgrading
  the code alone is not a database rollback.

Validation uses a synthetic historical database built with the five-icon
migration DDL, including a Ledger row inserted before the icon column existed.
The tests assert the reported historical fingerprint, row and trigger
preservation, rejection and rollback on drift, enrollment over authenticated
HTTP boundaries after upgrading, and v67/v68 package verification and staging.
