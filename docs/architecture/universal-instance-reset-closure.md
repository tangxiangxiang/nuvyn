# Universal instance reset: verification record

> **Archived verification record.** See [current reset architecture](instance-reset.md). Historical: this documents the retired generation-swapping reset. The current contract is [original-path reset](../user-guide/instance-reset.md); a documented reset backup or development-profile flag here is not a current prerequisite.

## Phase A isolated prototype (not a release or a support declaration)

Baseline: `581d556193640040552bc8e4bfe57be35eba7fb1` on
`verify/instance-migration-phase1a`. The results recorded here are from the local lab, not GitHub Actions. CI #588
applies to the baseline and does not run this prototype.

`scripts/dev-reset-isolated-prototype.ts` uses only fresh temporary fixtures.
It has no API route, UI, launcher integration or real-storage inputs. It uses
the real writer leases, SQLite schema and WAL, storage pairing, Git history,
fresh-candidate builder, and Linux cutover/recovery engine. The old fixture has
a Note registration and body, Git commit, attachment bytes and synthetic key.
A child holds the SQLite connection, a Vault watcher, an open file and the
writer leases; a second writer is denied. The parent requests shutdown and
waits for process exit before copying, including the final committed WAL
transaction. A separate temporary checkpoint is compared by content hashes and
verified by opening SQLite and checking the pairing, Git history and payload.
This is not an encrypted portable migration package or a retained production
checkpoint.

| What ran | Result |
| --- | --- |
| Native Linux, Node 24, non-root | Six real cutover process kills; independent recovery from each state passed |
| Kill after journal publication; after saving old Vault; after installing new Vault; after saving old Data; after installing new Data | All five restored the old pair; normal writer startup was blocked before recovery |
| Kill after commit publication | New pair remained active with new pairing and History IDs; old pair matched the independent checkpoint |
| Native Linux filesystem-only probe | Closed SQLite and watcher, verified checkpoint, renamed both roots, published a create-only hard link, and synced the directory |
| Native Windows / macOS | Not run; no attached host or runner for those platforms in this round |
| Browser, actual Vite restart, Setup, repeated reset, Legacy Docker | Not part of this isolated prototype |

Run from the repository with installed dependencies:

```sh
node --import tsx scripts/dev-reset-isolated-prototype.ts
node --import tsx scripts/dev-reset-isolated-prototype.ts --filesystem-probe
```

On non-Linux (or root), the script explicitly runs only the filesystem probe,
not the Linux transaction. Its directory-sync observation is not an assertion
of durability when unsupported. The process-kill cases do not simulate loss
of power, cross-volume durability, or external writers.

## Next evidence required

The Managed engine assumes POSIX ownership/modes and strict directory fsync.
Do not remove that platform gate or reuse its Linux-only startup fence as a
Windows safety guarantee. First collect native NTFS and APFS evidence for
directory identity, access controls, junction/link rejection, verified record
publication and rename after the supervised Vite process has actually exited.
A production development adapter needs explicit local authorization and a
startup fence active before even opening SQLite, including after a mixed-root
interruption. The same isolated transaction and fault cases must pass there
before exposing the button. Do not move on to Legacy Docker or alter the
existing Managed policy based on the Linux lab result alone.

## Phase A1: native evidence in the compatibility matrix

Baseline: `0775eef3ca7836f0ef215e29b0ea383317d41925` ([CI #589](https://github.com/tangxiangxiang/nuvyn/actions/runs/49190559974)).
The existing compatibility matrix runs the filesystem probe on Ubuntu
(Node 22), Windows (Node 24) and macOS (Node 24). Ubuntu additionally runs
the six process-kill cutover cases and the existing Managed regressions.
The A1 run for the exact commit is listed in the PR checks:
[validation PR #10](https://github.com/tangxiangxiang/nuvyn/pull/10/checks).
The native step prints an `A1_NATIVE` evidence record, not a blanket
platform-support result.

| Facility | Native result recorded by the probe / acceptance boundary |
| --- | --- |
| Vite and resource lifetime | An actual isolated Vite child registers a file in its watcher; it opens SQLite/WAL plus Note and Git-index handles, and executes Git. The parent confirms an active writer excludes another writer, waits for shutdown and process exit, and checks the last committed WAL row in a separately opened checkpoint. This does not exercise the production Vite plugin or Windows descendant-process management. |
| Paths and moves | Check both root identities survive same-volume renames; reject a nonempty destination, escaping symlink or junction, overlapping roots, and case collisions on a case-sensitive fixture. Case-insensitive filesystems must resolve the alias to the same file. The probe does not use a second volume. |
| Permission and contention | POSIX verifies owner and private mode plus an actual denied write. Windows reports the checkpoint DACL's inheritance protection, ownership and number of allow rules outside current user/SYSTEM/Administrators, and asserts that an exclusive handle held by another process blocks rename until released. An inherited ACL is evidence, not authorization. Directory access boundaries still need a protected, independently verified Windows checkpoint before product use. |
| Publication | Flush file data, create the journal name by hard link, reject republishing without replacing it, and check bytes and inode. Directory fsync must succeed on the probed POSIX platform; known Windows open/sync limitations are explicitly reported, not treated as a completed flush. A file flush and hard-link success do not prove power-loss durability. |
| Linux crash recovery | Keep the same six checkpoints, check the normal startup fence, and replay recovery twice before verifying the resulting pair. Non-Linux probes do not invoke the Linux transaction or change its platform gate. |

Local A1 recheck (native Linux, Node 24.24.0): the Vite/WAL checkpoint and
filesystem probe passed; directory sync succeeded. All six process-kill
cases passed with repeat recovery. In the mixed-root case, replacing the
Vault with an unknown directory blocked recovery without altering that
directory or the Data tree. Reinstating the original fixture identity
allowed the real recovery to complete.

Native Windows/APFS results must be read from the exact A1 runner logs before
claiming acceptance. The probe does not cover every reparse tag, Windows
symlink privilege configurations, separate physical volumes, or power loss;
unverified paths and layouts remain ineligible. If Windows cannot provide
durable directory publication, evaluate a single independently durable
generation selector pointing to **already verified and retained** roots,
instead of relaxing the two-root rename journal. Do not call the alternatives
durable until interrupted publication and recovery have been proved on the
target filesystem.

### A2 implementation boundary

Keep `npm run dev` as the entry point and have a lightweight parent own an
external control lease for the full lifetime. Start Vite as a direct Node
child with IPC and without a shell. An authenticated, explicitly authorized
request must be durably bound to the exact Vault/Data identities and current
instance before the child drains. Audit of `server/vite-plugin.ts`: its current
`server.close()` drains migration work, stops periodic maintenance, closes
Vite and releases the writer lease; it does not explicitly close SQLite.
For A2, close SQLite after draining and before releasing the lease, and wait
for child exit rather than only an IPC acknowledgment. Treat a still-running
Git subprocess, denied move or changed source identity as a stop condition.
Use a bounded graceful handshake on Windows rather than treating the
emulated POSIX signal as a successful drain. Verify the checkpoint after
shutdown, then make the proven platform replacement while still holding the
external lease. On restart, resolve any outstanding intent and prove the pair
**before** Vite can open SQLite. Only a proven committed new pair can proceed
to the existing Setup flow. No A2 launcher, API, or production behavior was
changed in A1.

### A1 runner evidence: CI #590

[Run #590](https://github.com/tangxiangxiang/nuvyn/actions/runs/49192046776)
tested `55230a6c6b0de6db45f45370a6b57b4b2f0fcb36`.

- Ubuntu Node 22 passed the native probe and all six crash boundaries.
  Identity replacement was rejected without modifying either store.
  Directory fsync succeeded and the fixture filesystem was case-sensitive.
- macOS Node 24 passed native Vite shutdown, WAL/checkpoint validation,
  identity and rename checks, POSIX permissions, link rejection,
  create-only publication and directory fsync. The fixture was
  case-insensitive. This job did not execute a storage transaction.
- Windows Node 24 reached the ACL step, where Windows PowerShell failed to
  load its `Microsoft.PowerShell.Security` module. It did not establish
  ACL, exclusive-handle, or journal durability evidence. The lab now uses
  .NET Framework's `Directory.GetAccessControl` to query the same real ACL
  without that module, while preserving the original assertions and
  separately reporting inheritance. Native re-verification is required.

These were same-volume probes. No A1 result enables Windows or macOS
online reset or proves cross-volume or power-loss durability.

## A2 increment: common startup and shutdown only

This increment deliberately has **no reset intent, storage replacement,
automatic reset restart, or Setup handoff**. The existing owner reset endpoint
still reports `reset-unsupported-storage` in the development smoke.

- `npm run dev` launches a direct Node child running Vite's own CLI, with
  inherited logs/stdin and existing arguments. The supervisor sends a stop
  notification over private IPC, waits for real child exit, and does not
  classify forced termination or a nonzero exit as graceful shutdown.
- In the Vite plugin, shutdown stops new writes and API admissions, stops
  Ledger maintenance and drains already admitted API requests and migration
  work. Vite closes its HTTP listeners/watcher, directly managed Git processes
  reach their close events, then SQLite explicitly closes before storage
  writer leases are released. This does not prove containment of arbitrary
  detached external processes.
- The isolated smoke starts real Vite with an explicit host, port and config,
  creates a synthetic Owner and Note, verifies watcher invalidation and
  rejects a competing writer. It stops via IPC, verifies lease release and
  persistent SQLite data, restarts the same fixture and tests POSIX SIGINT
  where applicable. Windows uses the IPC stop route, not simulated SIGINT.
- The local Linux smoke and `npm run dev -- --version` were exercised. The
  three-platform matrix runs the same smoke; platform results must be read
  from that commit's actual jobs. This increment does not certify an external
  control lease for a future offline transaction, Windows checkpoint ACL,
  a durable cross-platform selector, or complete Windows/macOS reset.

Keep later destructive operations off until the corresponding platform
storage, checkpoint, authentication and startup-fence requirements are
actually satisfied. Development CI runs asynchronously; complete green CI
remains required before merging or release.

## A2: authorized offline transaction in an isolated Linux development profile

The opt-in profile is intentionally not the normal checkout's Vault/Data.
For A2 integration evidence the runner creates it on a supported local
filesystem outside the repository and Vite root. The supervisor binds the
project and exact Vault, SQLite, work and control paths, checks private POSIX
ownership and modes, and keeps the existing writer lease in the independent
control tree across child exit, replacement, recovery and restart. No HTTP
route was added. The synthetic-only parent IPC entry requires a temporary
fixture profile with fixed directory names, an active Owner session,
reauthentication, `RESET`, and confirmation that outside writers are stopped.
A3 can call the internal authorization seam without changing the transaction.

The durable intent binds the initiating supervisor and Owner session, expiry,
source physical and logical proof, previous pairing/History IDs, and the
digest of a separately configured rotated Setup token. Raw credentials and
tokens do not enter the record or logs. A stop notification is not permission
to move storage: the supervisor requires both a graceful acknowledgment and
child exit. It borrows its control lease into the existing Linux cutover
engine; the latter owns both storage leases until it has verified the source
again and durably installed both startup guards. Managed storage retains its
existing configuration and protections.

The offline checkpoint preserves source rows (including authentication and
pre-existing missing-resource registrations), SQL integrity, Vault and Data
bytes, Git history, attachments and the effective key, with logical database
comparison and SHA-256 readback. It is private local data, not a portable
migration package. An isolated copy of the checkpoint boots real Vite and
serves the old Note; the test also decrypts a synthetic Diary record with
the backed-up key. An independently initialized candidate has fresh
pairing, Git History, internal Master Key and browser generation, no prior
Owner or business rows, and the existing Setup binding. Before serving
after restart, the supervisor verifies the checkpoint and both active
identities. A journal is decisive; an intent alone is never auto-replayed.

The Linux smoke exercises actual Vite before and after replacement:
incorrect password rejected without publishing intent; correct Owner
authorized; old session denied by the replacement; old Setup token refused,
new token permits Setup. It kills the real supervisor after Vite stops,
after checkpoint publication, after installing each storage root, and
after commit. It also kills interrupted recovery again, checks a corrupt
checkpoint blocks startup, and checks a failed replacement Vite listen
does not undo committed data. Existing A1 six-boundary tests remain in
the matrix. These are process-fault and integrity tests, not proof of
power-loss behavior or of all OS-specific descendants/I/O faults. A
tmpfs workspace was refused by the existing cutover check; the complete
local run used ext4. The CI fixture uses the runner's local test directory
and does not bypass filesystem validation.

The latest earlier #591 checks passed common startup/shutdown on Ubuntu and
macOS. Windows' smoke supplied an absolute drive path to Node `--import`
and failed before starting Vite; the smoke now passes a `file:` URL. The
history-suite Vite middleware fixture omitted `server.close`; its former
no-server fallback is restored and the specific regression passes locally.
Windows/macOS may run ordinary supervised development, but opt-in reset
execution remains disabled there pending platform-specific transaction
durability and Windows private ACL validation. Legacy Docker, generation
release, browser reset and browser Setup handoff are not part of A2.

### Phase A3 — Linux browser reset and Setup handoff

An explicitly opted-in Linux development profile can run the existing Settings
reset flow on a loopback origin. The supervisor owns a private external
`NUVYN_DEV_RESET_ROOT`; a new, empty root is initialized once, and existing
roots must match the expected layout. Ordinary development and production
keep their existing capability checks. Windows and macOS do not expose the
development reset action.

The browser reauthenticates the active Owner, confirms `RESET`, and confirms
external writers are stopped. The encrypted portable export is optional;
the independently validated local checkpoint is always required. Preparing
a reset returns a short-lived, HttpOnly browser receipt. The same Owner
session must prove receipt in a second request before the supervisor
accepts a stop. An unarmed, expired request can be replaced after
reauthentication; an armed or journaled request is never automatically reused.
The supervisor waits for the old Vite process to exit and reuses the A2
checkpoint, cutover and recovery implementation.

After verified restart, the new Setup page accepts the original browser's
receipt without presenting a bootstrap-token field. The server checks the
committed transaction, the receipt and fresh instance bootstrap binding. Old
sessions and the old Setup token do not work on the replacement. If the
browser receipt is lost, the operator can stop Vite and run
`npm run dev -- --dev-reset-setup-recovery` with the same profile. The command
publishes a recovery token in a private local file and prints only its path.
After restarting Vite, use the token on the manual Setup form and remove the
recovery file. This does not restore the old instance.

The Linux HTTP smoke runs real supervised Vite, rotates identities, checks
negative authorization, verifies the checkpoint and replays it in isolation.
The Linux Chromium smoke additionally drives the Settings and Setup screens
and checks the browser handoff across page reload. The browser environment
must supply Playwright Chromium. This phase does not prove sudden power-loss
durability or add Windows/macOS cutover support.

### A3 native continuation (isolated validation only)

[CI #593](https://github.com/tangxiangxiang/nuvyn/actions/runs/49198493682)
ran the Linux HTTP handoff and process-fault recovery successfully. Its first
Chromium run hit a synthetic fixture collision: opening the real app had
already initialized the Diary configuration singleton. The fixture now
sets up its known synthetic data regardless of that initialization order.
The History launcher regression dereferenced a Vite listener configuration
even when no development-reset profile was selected; listener checks now
run only for an explicitly authorized profile.

- **macOS:** The same two-root journal is exercised on a native runner's
  isolated APFS profile. The fixture path, owner/mode, lack of an extended
  ACL, device identity, non-overlapping paths, mount boundaries and actual
  directory sync are checked. A case alias must not bypass the startup
  fence while a target root is absent. CI runs real Vite, Chromium and
  supervisor interruption/recovery. The APFS adapter is deliberately
  limited to the isolated IPC fixture until those runs supply evidence.
- **Windows:** The native NTFS probe in #593 verified graceful Vite
  shutdown, exclusive-handle rename refusal, file sync, create-only
  publication and unchanged directory identities after rename. Directory
  sync returned `EPERM`; the original lab checkpoint inherited its ACL.
  The new isolated probe establishes and verifies a protected DACL before
  copying data, and tests a single SQLite selector transaction that binds
  both retained generations. Real child kills before, during and after
  publication verify the chosen generation and rejection of a mixed pair.
  These are pending runner evidence, not a product reset path. A
  standard-user SQLite selector test does not prove the durability of
  newly created generation directories under sudden power loss.
- Windows and macOS remain disabled for ordinary browser reset. No
  production Managed gate, Legacy Docker behavior, package protocol or
  application database schema was changed. See the validation branch's
  [exact commits and checks](https://github.com/tangxiangxiang/nuvyn/pull/10/checks).

[CI #594](https://github.com/tangxiangxiang/nuvyn/actions/runs/49199327399):
the macOS runner passed the isolated supervised cutover, API handoff and
process interruption checks. Chromium on Linux and macOS reached
`/setup?redirect=/vault` but the smoke waited for a URL ending exactly in
`/setup`; it now tests the exact pathname and origin separately from the
query string. New Owner creation in Chromium still needs a passing native
run. Windows stopped at a separate offline migration test timeout before
reaching the selector probe. The selector now runs independently after
successful installation, without masking other failures.

[CI #595](https://github.com/tangxiangxiang/nuvyn/actions/runs/49202076496):
the browser successfully reached Setup on Linux and APFS; the harness then
tried to reopen a tab in Playwright's single-page convenience context.
It now owns a context explicitly so that closing one tab leaves the cookies
and browser isolation in place for the replacement tab. The Windows
migration suite passed, and that runner reached the independent selector
probe. Windows PowerShell 5.1 rejected the probe's line-leading Boolean
operators before the ACL could be installed. The same ACL checks now use
complete conditions. No platform gate or product reset safety assertion
was changed.

[CI #596](https://github.com/tangxiangxiang/nuvyn/actions/runs/49203308776):
Chromium completed reset, opened a new tab, created the replacement Owner,
and consumed the handoff on both Linux and macOS APFS. Both runners also
passed the supervised interruption and checkpoint replay tests. On Windows
the protected DACL and all three selector process-kill cases passed, with
both generations independently verified and mixed pairs rejected. The
Windows platform job still failed on a separate staging migration test timeout
and an `EBUSY` cleanup error; the selector experiment is not a Windows reset implementation or a
power-loss guarantee.

The macOS development opt-in now uses the same local private profile as
Linux without the fixture-only IPC flag. HTTP and Chromium acceptance now
exercise automatic provisioning from an empty profile, without test IPC.
Same-volume APFS, mode/ACL, directory sync and loopback checks remain in
place; this does not change Managed Storage or Legacy Docker.

[CI #597](https://github.com/tangxiangxiang/nuvyn/actions/runs/49205824792):
Linux's HTTP and Chromium tests passed with an empty opted-in profile and no
test IPC flag. The Windows platform job passed the migrations and NTFS
selector probe. The macOS platform job stopped at unrelated canonical v67
staging and standalone checkpoint pairing timeouts, so it did not exercise
the new ordinary APFS opt-in. The isolated reset and browser steps now run
after successful installation even if those unrelated checks fail; those
failures still fail the platform job.

The Windows lab now flushes every candidate file and verifies the same bytes
afterward. It also rejects an absent selector without recreating it and an
absent selected Vault without returning the other intact generation. That is
evidence for a fail-closed startup decision, not for directory-entry survival
after power loss. Product reset on Windows remains disabled.

[CI #598](https://github.com/tangxiangxiang/nuvyn/actions/runs/49207226703):
all three native compatibility jobs passed. macOS exercised the ordinary
explicit APFS opt-in from an empty profile, without test IPC, through
browser Setup. Windows passed candidate file sync and refused to select
a fallback when the active record, selected Vault or pair identity was
invalid.

The Windows lab now performs the startup decision in a separate process.
The process holds the control lease, verifies the complete selected pair,
then starts a synthetic Vite instance with only that Vault and Data.
The missing-selector, missing-selected-Vault, and mixed-pair scenarios
must exit before Vite or a writable application database starts. This
still does not authorize the Windows product path or certify sudden
power-loss durability.

## A3 closure: supervised reset on Linux, macOS and Windows

The completed development flow uses Settings and the existing Setup page.
The Owner reauthenticates, confirms the operation and pauses outside writers.
The child durably arms the intent, drains work and exits, and only then can
the Supervisor verify the unchanged source, create the mandatory sealed
checkpoint, verify the fresh pair and commit the switch. The browser's
short-lived HttpOnly proof survives the service restart; it authorizes only
the matching Setup and is consumed when the new Owner is created. Neither
a raw Setup token nor a Master Key is sent to browser script by this flow.

Linux and macOS use the validated same-filesystem cutover. Windows on fixed
local NTFS keeps the original Vault and Data in place: one durable SQLite
selection commits both new paths together. The selector is bound to the
storage identities and the selected SQLite file. Private ACL and reparse
point inspection, control-lease fencing, candidate file flushing, first-boot
verification and subsequent master-key checks fail closed. A missing or
changed active generation never selects the old one automatically.
The development profile is explicit and initially empty; ordinary Vite,
production Managed configuration and Legacy Docker are not broadened.

**Verified implementation:** [`1a21652`](https://github.com/tangxiangxiang/nuvyn/commit/1a21652a20e9176b165885f105aaf15da79f90bc),
[CI #603, 16/16 jobs](https://github.com/tangxiangxiang/nuvyn/actions/runs/49213888731).

| Native runner | Evidence |
| --- | --- |
| Ubuntu / Node 22 | Empty-profile HTTP and Chromium reset; Supervisor fault recovery and checkpoint replay. |
| macOS APFS / Node 24 | Ordinary opt-in from an empty profile; HTTP and Chromium reset; process interruption and startup recovery. |
| Windows NTFS / Node 24 | Ordinary opt-in without a Windows test flag; real HTTP and Chromium through new Owner creation; stopped/checkpoint/committed interruptions; checkpoint tamper, active master-key loss, and direct-start refusal. |

The acceptance data is synthetic. Tests show independent checkpoint replay,
old-session rejection and new-instance identity rotation; no real profile,
production host or NAS was reset. Abrupt process interruption is tested,
not sudden power loss, network storage or arbitrary filesystem behavior.
A reset is a single generation switch; it does not delete the retained
original or provide a repeated-reset or automatic rollback UI. To recover
data, follow the verified-checkpoint or encrypted-backup procedure, rather
than deleting or editing control files.

Later browser-test-only follow-ups do not change the tested implementation.
Their own workflow results must still be clear before merging or release.
