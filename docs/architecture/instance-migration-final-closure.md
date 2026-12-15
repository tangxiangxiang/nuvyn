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

## Final release gate — Conditional

2026-12-13. The inspected remote baseline is
[`9cc356f8900d9998027d735cfd3ca258918bd188`](https://github.com/tangxiangxiang/nuvyn/commit/9cc356f8900d9998027d735cfd3ca258918bd188),
on PR #10, with main at `6425e29b06cc587d30419ec4e5c4edd44b656eac`.
[CI #575](https://github.com/tangxiangxiang/nuvyn/actions/runs/49062429417)
passed all 16 jobs at that exact SHA, including the separate production
migration browser step and Linux Compose/restore smoke. The final software
candidate is [`d5b1e9fc19ba7ae8897a32efa104a99d402737d7`](https://github.com/tangxiangxiang/nuvyn/commit/d5b1e9fc19ba7ae8897a32efa104a99d402737d7)
at schema 68. The following commit adds only this report. At write time the
new candidate had not completed GitHub Actions; #575 is the baseline result,
not the patch's CI. Match the [PR checks](https://github.com/tangxiangxiang/nuvyn/pull/10/checks)
to the report-bearing head at delivery before release.

### Production dependency decision

Reran `npm audit --omit=dev --json` against the configured npm registry.
The initial checkout returned 52 package entries (3 critical, 32 high,
11 moderate, 6 low). The clean, lockfile-based comparison at the same
registry returned 32 entries (1 critical, 19 high, 9 moderate, 3 low)
for both the baseline and main. Both pre-patch counting modes reported the
same 83 unique underlying advisory URLs, including one intrinsic Critical.
In particular, the installed-tree Critical entries for cross-env and
Excalidraw inherit the cross-spawn finding; they aren't separate Critical
advisories. After the surgical lockfile update the audit reported 29 entries
(1 critical, 16 high, 9 moderate, 3 low), 74 underlying advisory URLs,
and no new advisory URLs. The entries are not a count of reachable issues.

| Classification | Findings and production boundary |
| --- | --- |
| **Release blocker — corrected in this patch** | Server attachment/reference scanning parses imported Markdown with `typographer` and `linkify` enabled; Note tree and metadata code parse imported frontmatter. These are persisted-input paths on Linux, not only browser rendering or build tools. Same-major lock updates: markdown-it 14.2.0 → 14.3.3 ([smartquotes](https://github.com/advisories/GHSA-r7fv-28h4-cvq7), [link reference definitions](https://github.com/advisories/GHSA-gfr2-rv44-r23c)); linkify-it 5.0.1 → 5.0.2 ([CVE-2026-59887](https://github.com/advisories/GHSA-v245-v573-v5vm)); gray-matter's js-yaml 3.14.2 → 3.15.3 ([merge chains](https://github.com/advisories/GHSA-52cp-r559-cp3m), [ordered mappings](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj), [merge limit](https://github.com/advisories/GHSA-2883-xcg3-v3hh)). These affected pins also existed on main. Separately, [gray-matter 4.0.3](https://github.com/jonschlinkert/gray-matter/blob/e54a33b394e14a1808b88f939507f374552906e4/lib/engines.js) offers a JavaScript evaluator selected by document metadata. Routed server frontmatter parsing through one data-only wrapper which ignores JavaScript metadata while preserving the document body and existing YAML/JSON behavior. No exploitation testing performed. |
| **Not applicable — official Linux Docker** | cross-spawn 7.0.6 is present after production prune via Excalidraw → cross-env, also on main. [CVE-2026-137199](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) and the [two](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) [High findings](https://github.com/advisories/GHSA-w3gc-668g-rf8f) require native Windows subprocess handling. The shipped image stays Linux, and migration uses Node's execFile directly. 7.1.1 covers all three; [7.1.2](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.2) fits the existing range and is recommended separately for Windows hardening. |
| **Not applicable — features not used** | [Hono credentialed wildcard CORS](https://github.com/advisories/GHSA-88fw-hqm2-52qc): Hono 4.12.23 does not mount the affected CORS middleware; the API does its own Origin checks. The [mount boundary issue](https://github.com/advisories/GHSA-4m76-xfj5-7975) concerns `app.mount()`, not this app's `app.route()`. [Vue SSR](https://github.com/advisories/GHSA-g2v6-rqmx-r4w6): 3.5.35 is installed but the production server serves a built SPA, not Vue SSR. [DOMPurify 3.4.10](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j): the High finding requires template sanitization and then compilation; the first-party pipeline does not set SAFE_FOR_TEMPLATES, forbids forms, and inserts sanitized HTML as HTML rather than compiling it. [PostCSS 8.5.15](https://github.com/advisories/GHSA-r28c-9q8g-f849) and [source-map-js 1.2.1](https://github.com/advisories/GHSA-68fv-2mgg-jv7q): app-side export runs in the browser, without Node file or indexed source-map access; build input is repository-controlled. All existed on main. These determinations are for the linked advisories and paths, not blanket package exemptions. |
| **Fix recommended — defense in depth** | Hono 4.13.16 and adapter 2.1.6 are compatible targets for the current advisories. Static serving uses public dist only ([double decode](https://github.com/advisories/GHSA-rmxm-3fg6-px4f)); the [proxy issue](https://github.com/advisories/GHSA-jpvv-r467-5p4w) matters when operators rely on external path ACLs and forward noncanonical paths; stock Compose uses app authentication. No affected protected wildcard route pattern was identified ([RegExpRouter](https://github.com/advisories/GHSA-h7mg-cq63-vhpq)). Production does not register WebSocket upgrades. Recommended compatible updates also exist for DOMPurify, Vue, and PostCSS; they were not bundled into this blocker-only patch. |
| **Deferred — indirect browser-oriented chains** | Excalidraw → Mermaid/parser → Chevrotain's nested lodash-es 4.17.21 instances have the [template-import finding](https://github.com/advisories/GHSA-r5fr-rjxr-66jc), but app input was not found to control Lodash template import keys. The [nanoid findings](https://github.com/advisories/GHSA-28wg-ghj8-5hjv) involve caller-controlled generator sizes; current ID-generation paths don't expose sizing to untrusted input. Cheerio's npm undici 6.26.0 is from the Markmap chain, not the server's HTTP client; no path dispatching browser or Vault input to the affected npm WebSocket/TLS client was identified ([example advisory](https://github.com/advisories/GHSA-2m5v-pch6-74hx)). It may be present on disk after prune. Defer dependency-chain upgrades and verify again if adding SSR, server-side Markmap, configurable ID sizes, or proxy-only authorization. No Excalidraw, Vue, Vite or other core major upgrade, no forced npm audit fix. |

Remaining Moderate and Low issues include client-side Mermaid diagram
availability (an authenticated rendering path, recommend testing a compatible
Mermaid upgrade), CSS selector processing through the Markmap dependency tree,
Windows-only development-server behavior in esbuild, and KaTeX under a
prototype-polluted host. These were not treated as demonstrated stock Linux
release blockers. This audit covers npm dependencies, not the base image's
OS packages or Node's bundled HTTP library.

### Real-instance and package evidence

The Cloud environment has no attached Mac for the Owner's instance. The
read-only Mac results in F2 above are historical evidence: schema 68,
integrity ok, FK count zero, paired / owner-enrolled, no reported findings,
and full eligibility as of that scan. They are not a fresh check of the
running revision or current integrity. Do not repeat enrollment or cleanup.

The existing **2,321,460 B** v5 package was a separate-process read-only
snapshot, not an HTTP download. Its authenticated independent validation and
isolated Linux fresh/replacement restoration (97 non-DB hashes, 57 table row
digests) still count. The dedicated production browser suite and Compose
exercised HTTP online export on synthetic data, including the **751,668 B**
verified synthetic Compose package; neither is acceptance of the actual
Mac's online export. No new real package, actual HTTP Content-Length,
maintenance-barrier result, or scratch cleanup result was observed for this
pass.

- **Ledger:** stored rows agree in the earlier restoration. Actual business
  results were not compared in this pass. Use the same reporting period,
  currency and timezone with official Ledger overview, account, trend and
  transaction views on the source and isolated restoration. Check balances,
  assets/liabilities/net assets, income/expense, principal/interest,
  transfers/withdrawals and icons/settings; label a missing subtype as
  unobserved, not passed.
- **Diary:** earlier test compared encrypted rows, configuration, two events
  and four tasks; not a password unlock or plaintext check. In the isolated
  restoration the Owner enters credentials, confirms the protection state,
  reads one entry and checks Events/Todo. Check attachments or recurrence
  only where the actual dataset has a sample.
- **Note / Board:** reuse the prior stable ID, Markdown/file, Git, Board
  scene/material and reference evidence; no duplicated restoration and
  no claim of interactive history replay.

### Deployment and operational gate

- The v66 → v68 production-container exercise and fresh/overwrite Linux
  staging/cutover evidence above remain valid at their recorded revisions.
  Canonical and historical v67 → v68 follow the covered SQLite migration;
  prepare a stopped, consistent Vault + Data checkpoint before upgrading,
  and restore both plus the matching old binary if rolling back. Image-only
  downgrade is not a rollback for a migrated database.
- Update the Compose definition and add the isolated migration volume
  (`/app/migration`, with default work under `/app/migration/work`), retaining
  the existing Vault and Data mounts. An updated image alone does not add
  a Compose mount. See [Docker deployment](../deployment/docker-release.md).
- Legacy Storage supports export but not in-place browser overwrite.
  Managed Linux restore uses separate roots and retains a rollback pair;
  don't attempt another overwrite while that pair is retained. See
  [cutover and recovery](instance-migration.md).
- [Pre-enrollment Backup](../deployment/backup-and-restore.md#pre-enrollment-checkpoint)
  is an offline extraction artifact, not a formal restore package. A
  Partial Migration Package can be validated/staged but cannot overwrite
  an instance. The browser Blob fallback is capped at 64 MiB without the
  native save picker; use a streaming-capable browser or documented offline
  route where applicable.
- Entropy review: reviewed the branch diff, filenames and candidate patch
  for private databases, packages, scratch logs and common credential
  patterns. None found in the changed tracked paths. No data model, protocol,
  production config, or unrelated UI change. This is not a secret-scanner
  guarantee or independent full-code audit.

### Candidate verification

Typecheck, build and diff checks passed. The 11 targeted suites passed all
252 cases. Before committing, ran all three standard local suites: unit
6,988 passed / 9 skipped / 2 environment failures; History 185 passed;
Recovery 195 passed / 34 environment failures. All 36 local failures were
confirmed to hit the cloud runner's Unix-socket permission restriction in
tsx crash-test subprocesses (`listen EPERM`), not a failed assertion in
the parsing patch. No tests were disabled, weakened or given more time.
Final Actions on the pushed candidate must verify the full matrix. No new
Docker or real-Mac data test was substituted for that check.

### Release recommendation

**Conditional. Do not release yet.** The final patched SHA requires green CI
and independent review. Owner-only verification still required:

1. On the current Mac instance record the running revision, SQLite integrity
   and FK count, schema, pairing/origin, current findings and full eligibility.
   If healthy, make no repair.
2. Use **Settings → Data & Maintenance → Instance Migration** on that instance
   to generate or re-use one formal production online export. Enter the
   passwords only there. Record actual browser bytes versus HTTP Content-Length,
   authenticated independent validation, manifest/schema and preserved
   pairing/origin. Confirm the source remains operational and temporary
   resources are cleaned. Share only the verification summary, not secrets or
   the package.
3. Stage that package into separate, disposable storage and finish the
   Ledger and Diary checks above. Keep the source and NAS untouched.

### Follow-up: CI #576 reference coordinates — Blocked

[CI #576](https://github.com/tangxiangxiang/nuvyn/actions/runs/49065058266)
was **14/16** at `0b8d3824d67d3c956fdbc85a2e69dffa281b026f`. The unit
job showed failures in safe Note relocation and Bundle reference rewrites.
The Chromium Bundle case completed the Note move but stopped before the ZIP
download. This is a release-blocking product regression, not a runner retry.

Markdown-it 14.3.3's block reference rule uses absolute offsets into its
normalized parser input; previous versions supplied offsets into a local
definition string. The mapper now distinguishes these contracts, only walks
the lines consumed by that definition, and still proves the original raw
destination bytes before editing. The locked security fixes remain. The
added regression covers first-definition precedence, a masked directive,
frontmatter, CRLF and a shared image/link inside a block quote. Before the
fix, six relocation/Bundle tests reproduced the failure with the published
markdown-it tarball verified against the lockfile. After the fix, 161 focused
tests passed with all three updated packages verified against their locked
tarball integrities. A new exact CI run and the previously recorded Owner
checks are required before Ready.
