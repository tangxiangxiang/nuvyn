# Continuous Integration

CI runs on every push to `main` and every pull request. Feature-branch pushes
without a pull request do not trigger duplicate full runs. All four workflows
start independently; each cancels its own superseded runs for the same ref,
without cancelling another workflow's jobs.

## Verification workflows

| Workflow | Required jobs | Purpose |
| --- | ---: | --- |
| CI (`ci.yml`) | 5 | Typecheck, brand and production build; unit; History integration; Recovery integration; Tags scale |
| CI Browser (`ci-browser.yml`) | 8 | Six application E2E shards; Draft Store browser suite; authentication and production migration browser tests |
| CI Platform and Docker (`ci-platform.yml`) | 4 | Ubuntu Node 22, Windows Node 24, macOS Intel Node 24; packaged Docker smoke |
| CI Visual (`ci-visual.yml`) | 1 | Original macOS Markdown pixel baselines |

The fast CI result is useful for day-to-day development feedback, but is not a
release approval. All 18 jobs (the original 16, with two additional E2E shards)
remain required on the exact release commit. No tests or assertions have been
removed. All workflows have read-only repository contents permission.

The browser shards run on separate Ubuntu Node 24 runners. The application
config retains `fullyParallel: false`, `workers: 1`, and `retries: 0`: each
shard owns one server generation, Vault, and browser persistence. Shard 2 runs
the isolated Ledger onboarding E2E exactly once. Browser and visual jobs still
upload failure evidence with distinct artifact names.

The platform lane retains native runtime and filesystem checks, platform
smoke, offline/online/staged migrations, real Vite export, supervised shutdown,
native browser/API reset and Linux cutover recovery. Docker retains Compose
wiring, build-context exclusions, the production image build, packaged
authentication, Vault lifecycle, migration and Note Bundle recovery.

## Visual scheduling and iteration

Visual stays on the original macOS runner and keeps the native baselines; it
is not emulated on Linux or accepted as an optional check. Isolating it makes
its runner wait and retry visible without holding the fast CI workflow open.
A separate workflow cannot guarantee GitHub-hosted macOS runner availability.
If a required workflow fails or is cancelled, inspect its run and use
GitHub's **Re-run failed jobs** on that run when appropriate instead of pushing
a no-op commit or restarting all four workflows.

CI #710's Visual job executed in about 2m 33s once started; the four application
E2E shards took approximately 14–17 minutes each, and native Windows and macOS
Intel verification approximately 13m 30s. Six browser shards aim to reduce the
longest browser job without increasing workers against a shared database.
Actual end-to-end wall time depends on runner availability and the test mix;
measure the first new workflow runs before claiming a speed improvement.

## Release gate

Before creating a release tag, verify all four workflows succeeded for the
exact `main` push commit. The release workflow independently runs
`scripts/release-ci-gate.mjs` before the Docker build and again before publication. It uses read-only
Actions access and verifies the workflow file identity, repository, SHA,
branch, event, latest run number/attempt, and every required job. Missing,
queued, cancelled, skipped, failed, mismatched or unreadable evidence blocks
publication. A successful PR run or a successful run for a previous commit is
not sufficient. Successful jobs retained by a failed-job retry are accepted
only through the same successful run's latest job evidence.

All original release packaged smoke checks and multi-architecture publication
remain in place. Changes to job names or shard counts must update the explicit
release gate contract and its tests. If the repository has required branch
protection contexts, update the old four shard names to the six new names and
retain all other required contexts (Owner-controlled repository settings).

## Keeping CI maintainable

When adding a required local verification command, add it to CI or explain
why it is intentionally local-only. Keep platform-specific baselines out of
the cross-platform suite, and use fault-injection fixtures rather than timing
guesses for crash guarantees.
