# Speech Service Phase 2: OpenAI Compatible

## Provider and consumer boundaries

| Capability | MiniMax | OpenAI Compatible |
| --- | --- | --- |
| Buffered MP3 synthesis | JSON with hexadecimal audio | Binary MP3 from `POST {baseURL}/audio/speech` |
| Recorded audio transcription | Multipart, validates MiniMax duration | Multipart `POST {baseURL}/audio/transcriptions`, JSON `text` |
| Custom model, voice and destination | Yes, includes existing presets | Yes, no required models or voice presets |
| Native pronunciation dictionary | Yes | No; original text unchanged |
| Explicit connection tests on saved profiles | TTS and ASR | TTS and ASR |

Profiles can enable either capability or both. Default selections are independent; neither depends on an LLM profile. The provider adapter owns all upstream wire shapes. Note retains its player, segment caching and selection/version checks. Ledger retains its current audio recording, destination confirmation, and user review of transcripts before bookkeeping. Neither business flow falls back silently to a different service.

OpenAI-compatible requests follow the official [speech](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create) and [transcription](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create) endpoints. Compatibility with specific upstream models, formats or versions is not inferred from the protocol label.

## Configuration and safety

In Settings → AI → Speech services, add a profile, choose its protocol, and fill in the enabled capabilities. A protocol change requires a separate profile. Enter the **API root** (for example `https://api.openai.com/v1`), not an audio endpoint. The backend appends only the relevant audio path. Requests originate from the Nuvyn server, so Docker loopback denotes that container, not the host or the user's browser. HTTPS and the existing HTTP loopback exceptions are unchanged. No unauthenticated provider mode is added. URL user info, query/fragment and redirects are rejected. Changing the effective URL requires new credentials or clearing the old key, and invalidates TTS consent.

After saving, the authenticated Owner can separately test synthesis and transcription with an explicit confirmation that names the destination and mentions possible usage charges. Synthesis sends fixed text; transcription sends repository-owned, synthetic “Hello Nuvyn” MP3 (Flite via FFmpeg). Both consume existing request slots, use the saved version, and are cancelable from the editor. Tests never use Note text or Ledger recordings, mutate profile/defaults/consents, expose upstream response content, or enter the playback cache. Cancellation does not retract an upstream request that has already arrived.

Responses are bounded and validated; MP3 validation checks basic frame structure, not full decoding. Ledger retains its 30-second frontend recording cap, 1 MiB upload cap and server format/headers checks. The server verifies the PCM WAV length directly. For other containers with a provider that does not return duration, it does not claim to verify runtime duration or fabricate a duration. Transcription is never persisted by the Speech service.

The v3 playback cache uses profile ID/version, protocol, canonical destination, effective generation options, and input text. Existing MiniMax keys are unchanged for the same settings. OpenAI Compatible does not pass the pronunciation dictionary into its request or cache key. Settings retains the dictionary and shows the capability limitation only when relevant. New profiles do not become the default automatically.

## Storage and migration

`0074_speech_provider_protocols.sql` transactionally rebuilds only `speech_profiles`, preserving row identity, ciphertext, timestamps and revisions. Settings rows continue to store defaults, grants and legacy migration disposition untouched. SQLite canonical fingerprint v74 is `351f9ef1b0463ca7832904811d4ffb475a4794f0a9226f49f0504a18534927e4`. v67–v73 fingerprints and the instance migration package format are unchanged. Master-key validation still covers the whole Speech profile table; exports can carry both protocols.

## Verification

Use isolated SQLite databases and synthetic credentials for tests. The relevant suites cover canonical package v67–v74 verification and staged restore, both provider protocols, on-disk cache isolation, authenticated settings and transcription routes, and browser interaction with the saved-profile probe. Screenshots are captured from the isolated settings browser, not from real profile data. No paid or real third-party service is used; validate a particular deployment with the two built-in probes. Phase 3 polish, Realtime, streaming and additional protocols are outside this change.

Local targeted validation: 216 tests passed across nine files; the independent
history suite passed 185 tests. The local sandbox denies subprocess IPC
(`listen EPERM` in `tsx`) in existing crash-recovery tests. Those failures
also occur on the Foundation baseline in this environment; use GitHub Actions
for the unrestricted full recovery gate. No test assertions were weakened.

The production bundle completed. The existing 20 Note Speech and Settings AI
browser cases passed; the final focused browser run passed 12 cases covering
Ledger voice and the new desktop/mobile confirmation flow.

### Settings screenshots

![Saved compatible profile on desktop](speech-phase2/speech-profile-desktop.png)

![Saved compatible profile on a 430 px phone in dark mode](speech-phase2/speech-profile-mobile-dark.png)
