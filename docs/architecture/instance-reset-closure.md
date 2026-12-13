# Instance reset verification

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
