# Speech Service Phase 1

## Configuration and boundaries

- **LLM** remains in `ai_profiles`. **TTS** and **ASR** use the independent
  `speech_profiles` catalog, with separate nullable defaults in `settings`.
  One profile can serve either or both capabilities. A draft is never usable
  without a key and the applicable model. Changing or clearing the active
  LLM profile has no effect on an enrolled voice credential.
- The application accepts text and recording uploads on authenticated
  `/api/speech` routes. The instance write boundary and the exact
  same-origin rule for audio upload still apply. Neither request accepts a
  destination or provider credential. MiniMax request formatting and
  response parsing live in `server/speech/providers`; no second provider is
  advertised or enabled.
- TTS consent refers to the selected profile and normalized destination.
  A different destination requires explicit re-entry of the provider key
  and a fresh consent grant. ASR disclosure and confirmation are separate
  from TTS and occur before microphone access. A recording request carries
  the disclosed profile and version; if the default changed, the server
  rejects the upload rather than sending audio to a different endpoint.
  Nuvyn does not store the recording or persist the transcript as part of
  ASR. The user may separately submit the resulting text to AI bookkeeping.

## Upgrade and portability

Schema **73** adds the catalog and increments the canonical fingerprint.
Schemas 67–72 retain their existing fingerprints and table inventories.
The migration envelope and pairing protocol do not change. The new catalog
and settings are authoritative; the master-key proof covers speech and
LLM ciphertext. Cache data remains excluded from migration packages.

The legacy enrollment verifies the existing master key and ciphertext,
then copies ciphertext transactionally into one independent MiniMax profile.
It preserves the old voice and the actual old endpoint/models, not the
LLM endpoint/model. A TTS grant is inherited only for the same MiniMax
destination; there is no inherited ASR upload grant. Missing or unreadable
credentials retain the original data and leave the migration retryable.
The pronunciation dictionary stays in its existing storage location.
A used profile is never replaced by a silent fallback.

A browser reading session carries the exact profile/version. The cache
hash also commits to profile, protocol, destination, effective synthesis
parameters (including pronunciation rules), and text. Generation uses the
resolved configuration of the same request. Old cache files are not reused
by the new identity format and expire naturally under the existing 30-day,
512 MiB user limit.

For custom destinations use an HTTPS API root (plain HTTP is limited to
loopback). This phase does not add OpenAI Compatible, streaming ASR,
voice cloning, automatic provider switching, or a Diary speech entry.

## Verification

- Isolated tests cover verified credential enrollment, missing/wrong keys,
  authorization separation, independent defaults, stale profile versions,
  destination changes, bad provider responses and audio cache isolation.
- Encrypted package tests verify and stage every supported schema (67–73).
  A restored v72 fixture migrates the legacy ciphertext; a v73 fixture
  retains the independent speech credential and rejects the wrong key.
- Chromium verifies Note playback and dictionary, Ledger microphone
  permission/cancellation and text handoff, and live profile API/UI behavior.
  All upstream responses and credentials used by tests are synthetic.
- Production build and history integration passed locally. The full local
  run reported 7,183 unit passes; two historical Diary fixture failures were
  fixed and rerun successfully. The remaining two unit subprocess failures
  reproduce on the unchanged baseline. Recovery ran 195 successful cases
  and hit the same local Unix IPC permission limit in 34 subprocess cases.
  Full runner validation is tracked in GitHub Actions.
