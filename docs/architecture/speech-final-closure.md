# Speech Service: Final Closure

## Delivered scope

- **Foundation** (`c3c470d`, closure fix `290a89c`, CI #663): independent Speech Profiles, encrypted MiniMax migration, explicit consent, and cache isolation. Blocked legacy migration remains retryable or can be explicitly abandoned.
- **OpenAI Compatible** (`185d354`, [CI #664](https://github.com/tangxiangxiang/nuvyn/actions/runs/49970944692)): comparable configuration, native MP3 and multipart transcription adapters, independent TTS/ASR defaults, and saved-profile tests.
- **Final closure** (`b5bbeea`, [CI #665](https://github.com/tangxiangxiang/nuvyn/actions/runs/49986779411)): a compact editor and capability controls; voice preview replaces the duplicate TTS test; provider errors, historical fingerprint binding and browser regressions are addressed below.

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

The list shows name, protocol and configured models without exposing the key or full root. Editing, provider selection on creation, clearable defaults, and tools use the model-settings visual language. The Voice row has one play button rather than a separate synthesis test. The original closure required saving changed drafts before a probe. The UI hotfix below permits only a temporary voice override and retains the saved runtime configuration.

The server validates the authenticated Owner, explicit confirmation and saved Profile ID/version before and after the network operation. Preview accepts only a supported language preset and, optionally, a provider-validated voice ID. The server selects a fixed text and returns bounded validated MP3 with no-store headers. Transcription sends a repository-owned synthetic MP3 and requires a valid nonempty transcript, not a particular answer. Neither operation sends user content, changes defaults/revisions/grants, or enters the Note cache. The editor aborts outstanding requests and releases the audio/object URL on close, edit, cancel or unmount. If autoplay is blocked, the generated clip can be played without a new request. Cancellation does not recall a request already received by the provider.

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

## Speech UI hotfix

The editor now separates General, Speech synthesis and Speech recognition. Key removal is staged and reversible until Save. The transcription test sits beside its model field; Delete is on the left, with Cancel and Save on the right.

MiniMax uses a searchable Naive UI selector with localized names. Search works by name or ID; **Custom voice** reveals a Voice ID field and is selected automatically for saved IDs outside the catalog. OpenAI Compatible still uses a free-form Voice ID. IDs, not labels, are stored.

| Group | System voice IDs |
| --- | --- |
| Male | `male-qn-qingse`, `male-qn-jingying`, `male-qn-badao`, `male-qn-daxuesheng`, `presenter_male`, `audiobook_male_1`, `audiobook_male_2` |
| Female | `female-shaonv`, `female-yujie`, `female-chengshu`, `female-tianmei`, `presenter_female`, `audiobook_female_1`, `audiobook_female_2` |

The [official system-voice documentation](https://platform.minimaxi.com/document/T2A%20V2?key=66719005a427f0c8a5701643) identifies all 14 IDs; the [current T2A reference](https://platform.minimax.io/docs/api-reference/speech-t2a-websocket) documents the 2.8 model family. Neither guarantees all account/model combinations. The six-ID legacy-enrollment allowlist and the saved/default voices are unchanged. SQLite remains v74; fingerprints and package/cache formats are unchanged.

Preview sends only the saved profile selection, confirmation, sample language and an optional temporary voice ID. Editing the destination, replacing/clearing the key, or changing the TTS model requires saving first. Disabled or new TTS profiles cannot preview. ASR probes are independent of voice edits. Voice switches and editor closure cancel outstanding previews and release the old audio. The server rechecks Owner and profile-version boundaries and does not persist preview audio or voice overrides. Note synthesis rejects voice overrides.

### Hotfix screenshots

| View | Before (Phase 3) | After (OpenAI Compatible) | After (MiniMax) |
| --- | --- | --- | --- |
| Desktop light | [Before](speech-final/speech-profile-desktop-light.png) | [After](speech-ui-hotfix/speech-profile-desktop-light.png) | [MiniMax](speech-ui-hotfix/minimax-profile-desktop-light.png) |
| Desktop dark | [Before](speech-final/speech-profile-desktop-dark.png) | [After](speech-ui-hotfix/speech-profile-desktop-dark.png) | [MiniMax](speech-ui-hotfix/minimax-profile-desktop-dark.png) |
| 430 px light | [Before](speech-final/speech-profile-mobile-light.png) | [After](speech-ui-hotfix/speech-profile-mobile-light.png) | [MiniMax](speech-ui-hotfix/minimax-profile-mobile-light.png) |
| 430 px dark | [Before](speech-final/speech-profile-mobile-dark.png) | [After](speech-ui-hotfix/speech-profile-mobile-dark.png) | [MiniMax](speech-ui-hotfix/minimax-profile-mobile-dark.png) |

The isolated browser uses synthetic credentials and audio. It covers temporary voices, delayed responses, unchanged profile versions, keyboard/touch selection, saved custom IDs, staged key removal, and mobile/desktop layout. The authenticated route tests also exercise both provider adapters and field rejection. Use the commit containing this report and its [main CI run](https://github.com/tangxiangxiang/nuvyn/actions/workflows/ci.yml?query=branch%3Amain) for the final SHA and CI status; real provider/model availability and Owner UI acceptance are separate.

Local hotfix evidence: 80/80 focused tests, 185/185 History integration tests,
and 14 distinct Chromium Settings cases passed, including all eight Speech
desktop/mobile and light/dark combinations after fixing the two initial
desktop-light failures. Type checking, production build, and icon checks
passed. The local full unit run passed 7,224 and skipped 10; two subprocess
cases failed before their recovery assertions because the sandbox denied the
`tsx` CLI IPC listener. The local Recovery integration attempt also did not
provide a green gate. Full-suite acceptance is tracked in the candidate's
GitHub Actions run; no test was skipped or weakened for this hotfix.
