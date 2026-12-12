# D3 cleanup execution and verification

Development baseline on `verify/instance-migration-phase1a` was
`b9b927acda7118c6f7252e7fc69c1bcf8b28d016`. SQLite remains at v67.
Implementation commit **`69adc92646382e3c7a24029001e2707a65331d90`**.

## Execution boundary

Settings → Data & maintenance → Data Integrity now supports selection,
planning, backup, explicit confirmation, execution and an independent
post-operation inspection and migration preflight. The three production
cleanup endpoints share the repair routes' Origin, session and password
checks. See [the operating procedure](data-integrity.md#d3-archival-removal).

The preview is session-scoped. It grants no deletion authority. Plan selection
binds exact snapshots of eligible rows to the storage generations and current
pair. Limits are five minutes, 16 plans, 2,000 selected rows per plan and
1 MiB of plaintext. Version 2 records the Owner-approved basis, plan ID,
pairing, History identity, images and Note metadata. The encrypted repair
envelope is reopened and compared before download. The server checks the
digest of the reselected file and requires save confirmation. Local durability
is the Owner's responsibility.

A fresh reference index, Vault inventory, Git recovery check, database checks
and pairing gate protect current files and registrations, references, trash,
identity conflicts, pending work and uncertain cases. A foreign key alone is
never evidence of obsolescence. No verified-obsolete classifier has been
asserted for these records. Only explicit archival removal is offered.
The barrier, Vault and document locks protect a single IMMEDIATE transaction.
Domain deletion keeps a stable tombstone and hidden preference. The archive
retains document fields, shared tag identities and original association IDs.
Derived embeddings are invalidated. No image, Markdown or Git file is removed.

## Isolated evidence

Each fixture started with 21 registered Notes, 5 missing bodies, 1,697 foreign
image registrations and a referenced current image. Both started blocked.

| Scenario | Images removed | Note rows removed | Remaining reviewed records | Export |
| --- | ---: | ---: | --- | --- |
| Eligible selection | 1,697 | 5 | 0 | Complete v3 package independently verified |
| Mixed protection | 1,694 | 4 | 3 images and 1 Git-recoverable Note | Blocked |

The tests used real authenticated Hono requests across 34 pages. The mixed
case retained a current identity overlap, a live reference, a recycle-bin
association and the Note with a verified Git candidate. A forced SQLite abort
after image removal left both categories intact. Additional checks exercised
changed fields, new references, duplicate selection, expiry, maintenance
contention, wrong Origin, wrong password, missing confirmation, mismatched
bytes, replay and tampering. Recovery compared documents, tags, associations,
visibility, image registrations and trash in isolated copies with the original
rows. The CLI also restored 1,702 entries. Recovery restores metadata only.
It can reintroduce missing-body findings. The source image bytes were checked.

Chromium production builds at 1280 px light and 430 px dark exercised actual
pagination, disabled records, explicit category selection, password confirmation,
download, wrong-file rejection, re-upload and execution. Each removed 51 of
53 synthetic registrations, left both conflicting rows intact and reported
blocked migration after a fresh preflight. The existing browser export test
also passed locally.

## Validation and limits

Type checking, production build, brand audit and Git whitespace checks passed.
After the sandbox denied local sockets and some parallel tests timed out, the
complete rerun used three unit workers with unchanged assertions and timeouts.
Unit tests passed 6,944 with 26 existing skips. History passed 185 and recovery
passed 229. The two managed-storage restore browser cases require non-root
Linux and could not run on macOS. Check the [verification branch CI](https://github.com/tangxiangxiang/nuvyn/pull/10/checks)
for those cases and the final release-independent acceptance gate.

No new dependency, database migration, generic job system, background cleanup,
export exception or online undo was introduced. Shared repair encryption,
workspace ownership, domain deletion, attachment scanning, migration inventory
and offline password input remain the authorities. Historical v1 image archives
remain readable. User data cleaned during this work **0 records**. No NAS,
production storage, release or main-branch operation was involved.

Coverage limits include physical power loss, real browser disconnection after
commit, device-specific storage failures and exhaustive interleavings with
other repair jobs. Repeat inspection after an ambiguous response. Only a
fresh eligible plan can authorize further removal. Larger or unverifiable
reviews stay read-only. Archived metadata cannot restore missing bodies.
