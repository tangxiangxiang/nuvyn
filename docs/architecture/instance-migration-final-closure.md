# Instance migration F2 acceptance — Conditional

2026-12-13. Repository tangxiangxiang/nuvyn, PR #10, branch
`verify/instance-migration-phase1a`. Main 6425e29b06cc587d30419ec4e5c4edd44b656eac
through bd64e9193c9058869bce0fe33d166c4da4b12016 (176 changed files before F2).
Baseline [CI #574](https://github.com/tangxiangxiang/nuvyn/actions/runs/49054367260) passed. The delivery message and [Actions](https://github.com/tangxiangxiang/nuvyn/pull/10/checks)
identify the final report commit and its CI result, which cannot be known before commit.
Current database schema 68. See [protocol and evidence matrix](instance-migration.md#recovery-artifacts)
for v1–6, canonical schema 67 read compatibility, archive types and extraction limits.

## Local Mac evidence

Node PID 24873 owned the Vault lease and held the SQLite file under the checkout
(`src/content`, `data/nuvyn.db`). It started at 09:33 before the 10:03 baseline
commit. Its exact loaded revision is unknown. All diagnostic code used the
synchronized checkout. No service restart, live enrollment, repair, deletion,
rebinding, password test or NAS access.

A read-only, query-only transaction with trusted schema off returned integrity_check
ok, zero foreign key violations, schema 68, paired / owner-enrolled. The current
scan completed without truncation or findings, including no key or pending
operation finding. Full export was eligible. No missing Note, foreign registration
or unregistered image was reported. No further cleanup indicated. Pairing confirms
enrollment. It does not prove which records were removed or recovered, or whether
the Owner still holds the original checkpoint and password.

## Real data exercise

Read-only SQLite backup via the snapshot code with generation checks and unchanged
connection data_version. This separate process cannot freeze other processes.
No observed change during capture. Not an HTTP download or a supported substitute
for the application's live write barrier. The encrypted v5 file was 2,321,460
bytes. verifyPackage independently authenticated schema 68, 164 entries, Git
history identity and matching Owner pairing. Mac isolated staging succeeded.

Local baseline production image, network disabled, UID 1000, read-only root,
disposable Linux volume. applyOfflineRestore completed both fresh and replacement
cutovers. The replacement target contained sentinel files. A wrong password failed
authentication and preserved both sentinels before successful replacement.
97 non-DB file hashes matched the manifest in each run. Compared sorted row
digests for 57 tables against the source, no differences. Ignored physical
identity fields and Vault key on image/trash rows. Excluded hidden directory
physical bindings, import receipts and auth sessions from row comparisons.
No active restored sessions. The private archive, password, staging tree and
comparison digests were removed after testing.

| Domain | Evidence and limits |
| --- | --- |
| Note | 16 documents, 22 tags, 22 associations, Markdown and Git files. No hidden rows to exercise. |
| Diary | 2 days, 2 events, 4 tasks, access configuration. No real attachment or recurrence sample established. Encrypted content was not decrypted. |
| Ledger | 18 accounts, 148 transactions, 23 categories and settings. Stored values compared. No independent balance/statistics recomputation or proof every subtype was present. |
| Board | Board, scene, three materials, asset and reference matched. No interactive history replay. |
| System | Owner, settings, key file, registration and 12 trash rows checked. Re-login exercised with synthetic credentials only. |

## Review across the branch

Review scope includes earlier closure records, code paths from main to the candidate,
and migration regressions. This is a focused review, not an independent line-by-line audit.

- Storage and authorization. Startup checks paired markers before writable initialization.
  Pending intent recovery checks generations. Rechecked separation, private jobs,
  Origin, Owner reauthentication, session ownership, upload bounds, TTL and filtered
  diagnostics. External writers still require operator coordination.
- Mutation. Missing-body eligibility, trash and foreign identities, physical proof,
  snapshot digests, exact transaction checks and recovery journals guard separate
  operations. Retained shared backup verification. Plan TTL and session checks
  recur but bind different evidence and side effects. Pairing eligibility intentionally
  allows findings that block migration. No general workflow layer introduced.
- Migration. Reviewed declared omissions, schema recognition, independent validation,
  scoped temporary data, control directory, cutover and restart. Only paired complete
  v3/v5 are eligible for replacement. Partial manifests v2/v4/v6 are stage-only.
  v1 can support historical matching. v5 does not provide v3 image provenance.
- P0: none identified. P1: the production Compose smoke inherited a globally named
  data volume despite project isolation, and cleanup uses down -v. Fixed before
  running it by assigning an independent random volume name per invocation.
- P2: cleanup and repair Blob downloads could advance after empty or truncated
  responses. Now bound Content-Length and reuse the counted downloader. Saved
  bytes still require server comparison before mutation. Added offline checkpoint
  extraction and navigation regressions. Extension-independent file selection retained.
- P3: remaining browser/device matrix and manual operability review below. No
  benefit demonstrated for merging repair and enrollment state machines.

Production npm audit reported 32 advisories (1 critical, 19 high, 9 moderate,
3 low). The critical Windows advisory is on cross-spawn 7.0.6 through
Excalidraw and cross-env, also locked on main. The migration snapshot uses
Node execFile. No direct migration use of cross-spawn found. Triage existing
dependency exposure separately before release. No automatic dependency changes.

## Isolated acceptance and limitations

The checkpoint CLI authenticated an unpaired fixture and rejected existing
destinations and both configured roots. Existing fixture tests cover retained
findings, bad password and isolated record recovery. No Owner checkpoint was
supplied for this run. This is extraction only. Cleanup archive recovery targets
a separate copy and refuses conflicts. See [recovery guide](../deployment/backup-and-restore.md#pre-enrollment-checkpoint).

Built local production Docker images from main 6425e29 and the candidate.
Created a v66 legacy instance with a synthetic Owner and Note, stopped it,
and reused its two anonymous volumes with the candidate and a fresh migration
volume. The same Owner logged in (HTTP 200), the Note matched and both markers
remained absent at v68. The v67 canonical and historical defaults are SQLite
fixture coverage. No production registry upload.

Default legacy production Compose verified 751,668 downloaded bytes against the
HTTP length and package verifier. Recreating the container retained Vault, Data
and unrelated migration files and recovered the abandoned slot. Docker smoke
also exercised authenticated complete and partial streams, refusal of partial
replacement, isolated restore, synthetic login and managed HTTP handoff for
setup and existing Owner. Direct legacy mount roots cannot be renamed in place.
No hardware power-loss or NAS claim.

## Final validation

Local typecheck, build and diff checks passed. Full npm test before the final
CSS correction passed 6,969 unit, 185 history and 229 recovery tests with
26 platform skips. Full final-revision validation runs in PR CI. Resolve
the delivery SHA with `git log -1 --format=%H -- docs/architecture/instance-migration-final-closure.md`
at delivery. The GitHub run linked in the delivery report is authoritative.

P1 fixed. On Mac, Playwright WebKit crashed entering Settings with ColorMix
in native stacks. Flattening the header's nested background mix preserved
its opacity and unblocked the flows. Rebuilt production assets passed five
cases each in WebKit (dark preference) and Chromium, covering export failure
and retry, cleanup and enrollment at 1280 and 430 CSS pixels. Synthetic
instances only. Managed production browser cutovers require Linux CI.
Docker exercises above preceded this CSS-only correction.

Safari, Edge, mobile devices
and dark mode were not manually accepted. Browsers without a native save picker
have a 64 MiB buffer ceiling for migration and enrollment. Larger packages need
a streaming-capable browser or documented offline migration where applicable.
A browser save prompt alone cannot prove the file reached disk. Keep and verify
the saved file. Expired plans require new preparation.

Hold release pending independent review, device acceptance and real credentials
/ business checks where applicable. No merge, release, tag or registry publication.
