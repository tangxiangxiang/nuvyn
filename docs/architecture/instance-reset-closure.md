# Instance reset verification

> Historical: this documents the retired generation-swapping reset. The current contract is [original-path reset](../user-guide/instance-reset.md); a documented reset backup or development-profile flag here is not a current prerequisite.

Baseline: `d84ec9637652d2c6d506d47187b2f2c95c27c123` (CI #580).
Final candidate: the Git commit containing this report; record its exact SHA
and Actions URL in the delivery result rather than embedding a self-referential hash.

## Implementation

- Owner and session-bound, two-stage reset with reauthentication, exact saved-package
  SHA-256/length, typed `RESET`, and fresh source identity validation.
- Same exclusive cutover workspace, launcher, journal and rollback model as
  managed restore. A reset confirmation is a private create-only handoff record,
  not a migration package format.
- Independent fresh SQLite/Vault identities and a durable, token-protected Setup
  boundary. New browser storage generation, stale-tab write rejection, and
  same-origin state notification. External Master Keys are not modified.
- Unsupported deployment, incomplete packages, retained cutovers, expired
  sessions, altered source, and wrong confirmation do not authorize replacement.

## Evidence and limits

- Isolated local production launcher HTTP smoke verified full package download,
  independent authentication and restore staging, reselected-file rejection,
  supervised restart, previous-cookie rejection, rotated Setup authorization,
  and safe write rejection for old-generation browser requests. All data was synthetic.
- The packaged Docker smoke runs the same HTTP fixture on three independent
  disposable volumes, with an actual token configuration rotation between the
  initial and reset runs. Run this in CI; Docker was not present in the local cloud executor.
- The Playwright Settings specification covers Legacy disablement, Desktop and
  430px dark layouts, file reselect and exact confirmation. The local Chromium
  executable was unavailable, so browser rendering requires the CI job.
- After physical cutover commits, existing recovery preserves the verified new
  generation; it does not promise to automatically revert arbitrary later
  startup failures. Old data is retained, not securely erased. Backups remain
  independent and can be staged into fresh supported storage.
- No main merge, release, production deployment, or access to real data.

## Safety and compatibility follow-up

Baseline for this follow-up: `e2c692e59cead98f1b2c1289a939d47e42b9f686`
([CI #583](https://github.com/tangxiangxiang/nuvyn/actions/runs/49129173583),
16/16 passed).

- Reproduced with a synthetic v68 database that had both Standard Diary and
  AI ciphertext: the runtime could open both using the old Managed mount-root
  key, while the live snapshot returned `master-key-unavailable-or-mismatched`.
  Reset source proof also previously ignored a change to that mount-root key.
- Runtime, live integrity checks, snapshot and reset now share one precedence
  rule. Only the configured live Managed pair gets the old internal path.
  Offline sources and private candidates remain explicitly scoped. A bounded,
  stable-file read rechecks file identity and the effective key; the live reset
  snapshot and source proof must agree before preparation can finish. Neither
  the historical file nor externally configured keys are moved or rewritten.
- The Setup binding verifies the configured explicit token and stops startup on
  a mismatch when Setup is pending. A new token is an operator prerequisite,
  not a server assertion of rotation. Existing one-time binding, digest-only
  persistence and atomic removal at Owner creation are unchanged.
- A deterministic shutdown test pauses the final temporary backup unlink.
  The old path published a ready plan after shutdown started. The handoff now
  rechecks cancellation, session and expiry after the unlink, before publishing
  the plan. No durable confirmation is written on this path.
- See [lifecycle design](instance-reset-lifecycle-design.md) for the
  unimplemented Legacy initialization, Managed adoption and previous-generation
  finalization recommendations. No new protocol version or database schema
  was introduced. Exact CI outcome belongs to the resulting commit's Actions run.
- Local typecheck, production build, and 185 History integration tests passed.
  The full unit run reported 7,018 passed and nine skipped; two existing
  subprocess cases could not open a `tsx` IPC pipe in the sandbox. Recovery
  integration reported 195 passed and 34 real-process cases blocked by the
  same IPC restriction. Full platform and browser acceptance is delegated to
  GitHub Actions.
