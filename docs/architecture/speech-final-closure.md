# Speech Service: Final Closure

## Delivered scope

- **Foundation** (`c3c470d`, closure fix `290a89c`, CI #663): independent Speech Profiles, encrypted MiniMax migration, explicit consent, and cache isolation. Blocked legacy migration remains retryable or can be explicitly abandoned.
- **OpenAI Compatible** (`185d354`, [CI #664](https://github.com/tangxiangxiang/nuvyn/actions/runs/49970944692)): comparable configuration, native MP3 and multipart transcription adapters, independent TTS/ASR defaults, and saved-profile tests.
- **Final closure** (this commit): a compact editor and capability controls; voice preview replaces the duplicate TTS test; provider errors, historical fingerprint binding and browser regressions are addressed below.

## Architecture and capabilities

LLM profiles support AI Chat and Ledger analysis; Speech Profiles never use their credentials at runtime. The `speech_profiles` table stores the profile ID, display name, protocol, encrypted key, canonical API root, optional TTS model/voice, optional ASR model, revision and timestamps. Separate settings IDs select Note TTS and Ledger ASR, without provider fallback or a shared enable switch. Legacy copy is an explicit one-time compatibility path, not a second runtime.

| Capability | MiniMax | OpenAI Compatible |
| --- | --- | --- |
| TTS | Synchronous JSON/hex MP3 | Binary MP3 via `/audio/speech` |
| ASR | Multipart `/speech_to_text`, validates reported duration | Multipart `/audio/transcriptions`, requires JSON transcript |
| Model, voice, API root, credentials | Configurable; built-in voice presets are optional | Configurable; no required vendor model IDs |
| Pronunciation dictionary | Native adapter parameters | Unmodified text; no substituted characters |
| Voice preview and ASR probe | Saved profiles, on demand | Saved profiles, on demand |

New adapters go through `server/speech/providers/index.ts`: keep wire format, provider-specific parameters and bounded response validation in the adapter, and share the prepared generation options with cache identity. Note/Ledger use the capability API and versioned selections, not provider request fields. The UI now calls `src/lib/speech-api.ts` directly for profiles, dictionaries and cache; redundant Speech wrappers are no longer in the AI API client.

## Settings and preview

The list shows name, protocol and configured models without exposing the key or full root. Editing, provider selection on creation, clearable defaults, and tools use the model-settings visual language. The Voice row has one play button rather than a separate synthesis test. A changed draft requires saving before any subsequent probe.

The server validates the authenticated Owner, explicit confirmation and saved Profile ID/version before and after the network operation. Preview accepts only a supported language preset, selects a fixed text on the server, and returns bounded validated MP3 with no-store headers. Transcription sends a repository-owned synthetic MP3 and requires a valid nonempty transcript, not a particular answer. Neither operation sends user content, changes defaults/revisions/grants, or enters the Note cache. The editor aborts outstanding requests and releases the audio/object URL on close, edit, cancel or unmount. If autoplay is blocked, the generated clip can be played without a new request. Cancellation does not recall a request already received by the provider.

## Security, storage and compatibility

- Saved keys are never returned to the browser. A blank field preserves a key; an explicit clear removes it, clears affected default references and revokes that profile's read-aloud grant. Destination changes need a replacement key or explicit clearance. The API root permits HTTPS and the existing HTTP loopback exceptions; full audio endpoints, URL credentials, query, fragment and redirects are rejected. Origins are resolved from the Nuvyn server; Docker loopback means the container.
- Note's consent is bound to the profile and canonical destination. Non-default grants can now be revoked in that profile's editor. Revocation and subsequent reads use version-checked selections; downloaded audio cannot be recalled. Ledger asks before recording for the actual destination, binds upload to the ASR ID/version, and never uses Note consent. Its 30-second browser capture and 1 MiB upload boundaries remain. Non-WAV formats without reported duration cannot be verified server-side to exact duration. No original recorded audio or transcript is persisted by Speech.
- Note retains the v3 cache, keyed by profile ID/revision, provider, canonical root, generation parameters, effective dictionary and text. The 512 MiB limit, 30-day idle retention, in-flight coalescing, validation, atomic writes and reset behavior are unchanged. Cached MP3 is not encrypted at rest and remains scoped to the current account.
- SQLite remains v74, with no new migration or package format. Historical fingerprints are unchanged, and v73/v74 map to literal historical versions. Complete v67–v74 packages remain supported forward and encrypted speech keys are included in master-key verification. A v74 export is not a rollback package for alpha.26.

## Closure evidence

- **P3-01:** both adapters classify reliable HTTP credentials, throttling and availability errors. MiniMax business codes use the [official error reference](https://platform.minimax.io/docs/api-reference/errorcode); only documented model/voice errors get specific messages. Other errors stay generic. Upstream error bodies and user content are not echoed or logged. Note, Ledger and the editor share the same translated messages. No automatic retry or provider fallback.
- **P3-02:** the version binding regression pins v73 and v74 fingerprints to their package versions; migration tests exercise older schemas and the v74 round trip.
- **P3-03:** Chromium coverage exercises confirmation, cancellation, failure/recovery, real MP3 playback with simulated autoplay denial, suppression of stale results, focus restoration and unchanged defaults. The screenshots are from synthetic isolated profiles, not real user data.

### Settings screenshots

Before: [Phase 2 desktop](speech-phase2/speech-profile-desktop.png) and [430 px dark](speech-phase2/speech-profile-mobile-dark.png). After: clear-key control, a play button beside the voice field and a separate ASR test.

| | Light | Dark |
| --- | --- | --- |
| Desktop | [Desktop light](speech-final/speech-profile-desktop-light.png) | [Desktop dark](speech-final/speech-profile-desktop-dark.png) |
| 430 px | [Mobile light](speech-final/speech-profile-mobile-light.png) | [Mobile dark](speech-final/speech-profile-mobile-dark.png) |

## Acceptance and maintenance

Read the exact candidate SHA from the commit containing this report and the result from its [main-branch workflow run](https://github.com/tangxiangxiang/nuvyn/actions/workflows/ci.yml?query=branch%3Amain). The immutable success decision belongs to that workflow run, not a self-reference inside the commit.

Local and CI evidence is automated; it does not verify a real paid endpoint, native Android/Safari codec behavior, or a particular voice/model on a user's deployment. To verify a real device on an isolated instance, play a selected synthetic Note sentence, background and resume, then record a synthetic Ledger expense and discard the editable draft. Separate provider reachability from playback, recorded codec, transcription and draft parsing. No Realtime, streaming, audio-format expansion, further provider, or automatic health monitoring is introduced.

Local evidence for this closure: production build and icon lint passed; the
focused run passed 295 tests and History integration passed 185. The new
Settings browser flow passed desktop and 430 px in both themes. The full
local unit run passed 7,221 (10 skipped); two subprocess tests hit the
known sandbox IPC restriction and the reset test rejected the runner's
tmpfs. The reset failure reproduced on Phase 2 and passed on the same
candidate using a supported isolated filesystem. Recovery integration
passed 195; 34 subprocess cases hit the same IPC restriction before
their recovery assertions. GitHub Actions is the unrestricted gate for
the full suite, Docker and native platform checks. No assertions were
relaxed; the Ledger browser timeout test now expects the shared localized
message and still verifies that text survives and a second recording works.

The final browser results cover 34 distinct cases: 4 previews/probes across
desktop/phone and light/dark, 14 Note Speech cases, 10 Ledger voice cases,
and 6 existing Settings cases. The phone confirmation controls were also
exercised with Chromium touch input. These runs are not physical-device or
real-provider acceptance.
