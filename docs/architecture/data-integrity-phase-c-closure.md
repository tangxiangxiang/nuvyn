# Data Integrity · Phase C Closure

## CI #550 and #551 follow-up

The Docker auth smoke retained SQLite but replaced the Vault with empty tmpfs on container restart. Startup correctly reported `storage-pairing-incomplete`. The fixture now retains both roots and asserts the same paired UUID after each restart. CI #551 then failed during host-side cleanup: the unprivileged GitHub runner could not remove the marker written by the container UID. The fixture now provisions two disposable Docker-managed named volumes and removes them through Docker after each run. Authentication assertions and production validation are unchanged. The next CI run is required for Docker verification.

## Independent audit follow-up

An invalid or unreadable pairing marker now blocks startup in both production and Vite before the normal writable database connection opens, so migrations, attachment cleanup, and Vault reconciliation cannot run. A read-only pairing probe distinguishes absent evidence on a legacy install from invalid evidence. Only a durable, generation-checked intent may be resumed before normal initialization. Trusted backup alternatives for legacy enrollment and the pre-intent fresh-install window were not changed. Local verification: 78 focused tests passed, server type checking passed, and real Vite rejected a corrupted marker before creating SQLite or seeding the Vault. The healthy Vite export still independently verified 772,148 bytes.

## Scope and baseline

- Baseline: `a02551a292676b0a711c4764fd149081e2518c0c`, [CI #549](https://github.com/tangxiangxiang/nuvyn/actions/runs/48732356589), 16/16.
- Delivery: [draft verification PR #10](https://github.com/tangxiangxiang/nuvyn/pull/10), branch `verify/instance-migration-phase1a`. The delivery SHA is the original commit that adds this document (`git log --diff-filter=A -1 --format=%H -- docs/architecture/data-integrity-phase-c-closure.md`); the exact SHA and workflow run are reported together after push.
- This change does not execute data repairs, remove historical registrations, modify the Owner’s existing Vault/DB, or deploy to NAS. Phase D waits for independent audit.

## Pairing protocol

One stable random pairing ID is stored in SQLite `settings` (`storage.pairing`) and `Vault/.nuvyn/storage-identity.json`. The same record includes its provenance: new instance or verified backup. It is not a content digest, a deployment identity, the History Vault UUID, or the attachment path-derived `vault_key`. The schema remains 67; Note and Resource IDs are unchanged.

| State | Evidence | Behavior |
| --- | --- | --- |
| Paired | Two matching valid records, no unfinished enrollment | Continue full Data Integrity, physical identity, and migration checks. |
| Unpaired | Both records absent | Legacy use continues. No full export. Explicit partial export remains limited to the existing exact omission allowlist. |
| Incomplete | One valid side missing, or durable enrollment pending | No migration. Startup completes only a provable original intent, otherwise stops before reconciliation. |
| Mismatched | Two valid records disagree | No migration or startup reconciliation. Neither record is overwritten. |
| Unverified | Persisted evidence is unreadable, malformed, or otherwise cannot be validated | No migration. Inspection does not promote it to paired. |

## Enrollment and crash recovery

New pairing runs before first startup seeding for provably empty roots, under both existing lifetime writer leases. Upgrade never creates an identity for existing stores. The explicit offline `enroll-pairing` command requires a version-1 encrypted backup independently known to be matched, offline confirmation, and read-only evidence comparison while both stores are fenced. It verifies the backup first, then compares every non-database inventory entry and typed SQLite rows of two independently checked snapshots; the exporter-generated session revocation timestamp is the sole excluded column. Paths, timestamps, filename match ratios, or owner confirmation alone are not enrollment evidence.

The durable SQLite pending record stores the expected prior unpaired state, immutable new ID and provenance, and the Vault, Data, and first database file generations. The Vault marker is staged, synced and published create-only; only after verification does one SQLite transaction write the final record and remove the intent. Recovery continues the same intent, validates the original generations, and refuses to replace unrelated files. Physical generations protect only interrupted enrollment; the completed pair is portable. SQLite uses at least FULL synchronous mode for the intent and commit. Directory sync follows the existing cross-platform policy.

## Migration and compatibility

Preflight reports pairing independently of resource integrity. Capture, independent package validation, restore staging, installation and startup verify the relevant local or declared pair again. Matching IDs do not permit ignoring foreign image registrations, incorrect attachment generations, missing content, or damaged data.

Manifest v3 is a paired complete package and v4 is a paired partial package. Both require agreement between the authenticated declaration and the two serialized markers. The encrypted envelope is unchanged. Legacy v1 and v2 packages are still independently verified in their original format. Isolated staging remains supported; v1 cannot overwrite an instance, and all partial formats remain non-restorable. An unpaired instance can still explicitly request an eligible v2 partial export, without a pairing claim. No old package is re-labeled or edited to qualify.

## Phase B P2 follow-up

Data Integrity now records the first missing nested path segment and rechecks the already observed ancestor identities before classifying it as missing. Note existence-only checks revalidate the resolved path and the leaf generation, without reading the Note body in that check. A directory or Note replacement becomes an unverifiable critical finding rather than an allowed omission.

## Validation and limitations

- Targeted server suites: **100 passed** (pairing, integrity, online/offline migration and cutover). Pairing regression cases include legacy, one-sided, conflict, non-matching legacy backup, successful enrollment, path relocation, staged restore, and unchanged old-package verification.
- The process-kill tests use on-disk SQLite WAL and real child processes, killing the writer after the intent commit and after Vault publication, then reopening and completing the same UUID. They are not hardware power-loss tests. Production Docker and browser restore are covered by the validation branch’s CI, not claimed as locally executed.
- The isolated Linux Vite HTTP smoke exported and independently verified **772,148 bytes** using both zero configuration and recovery from a missing explicit work directory. The smoke checks the archived pairing record along with synthetic Note, Git, Ledger, and Board data.
- A legacy source with neither a trustworthy matching backup nor sufficient equivalent evidence remains usable but cannot produce a full migration package. The enrollment command deliberately refuses changed authoritative records rather than inferring a match.
- On supported platforms, progress past journal commit is recoverable. There is no automatic binding if initialization is interrupted before a durable intent exists and the roots can no longer be proved fresh. Filesystems without reliable generation metadata or create-only publication fail closed.
- Local full-suite runs can hit the baseline cloud sandbox restriction on older tsx CLI children using Unix IPC; do not count those checks as green. The GitHub Actions run for the delivery SHA is the authority for Windows/macOS, production Docker, browser, and full-suite results. No production instance was checked or changed in Phase C.
