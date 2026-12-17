# AI

## Ask about your Ledger

Open the assistant in Ledger to look up a person, merchant, place, or keyword in a transaction note. You can narrow the search by date, account, category, or transaction type. The totals cover all matches even when the answer shows only the first page. Ask for the remaining transactions or complete notes if you need them. The assistant can quote short matching snippets, and it withholds recognized payment and credential data.

Try “Find transfers mentioning North Cafe and tell me how much left my account,” “Show my total assets, liabilities, and net worth,” or “Compare my month-end net worth for the past six months.” Current totals follow the Ledger dashboard, including active future-dated entries. Historical points use Ledger-local cutoffs and mark an unfinished month as partial.

## Manage AI Profiles

Open **Settings → AI**, click **Add profile**, and enter a name, protocol
(Anthropic or OpenAI), API key, optional HTTP(S) API root and model. Multiple
profiles may use the same protocol. The name identifies your configuration;
protocol specifies the API format, not the service brand.

Open **Advanced model capabilities** to enter the context window and maximum output in tokens for AI Finance. Leave the fields blank for automatic limits. For a compatible gateway, use the limits documented for your specific endpoint and model. Each new turn uses the selected Profile's settings and stays in the same Finance conversation when you switch models.

Finance keeps complete recent messages while they fit. It summarizes older turns as the model window fills, and the original conversation remains available. If a smaller model or gateway cannot fit a request, shorten the current question or select a Profile with a larger context window.

Click **Save**, then explicitly choose **Set as default** when the profile should
serve Chat and document/metadata generation. Adding or selecting a profile for
editing never changes the default. There is one global default, shared by AI
features; already-running requests keep their starting configuration.

Click a profile to edit it. A blank API Key field preserves the saved key;
**Clear key** removes only that profile credential after confirmation. Changing
a protocol with a saved key requires confirmation that the credential and
endpoint support the new protocol. Switching profiles, closing Settings or
leaving the AI section asks before discarding unsaved changes. Save failures
retain your form. Connection status resets whenever its form changes.

Deleting a configuration identifies its name and protocol and permanently
removes its Profile record. Deleting the default additionally asks permission
to disable AI; no remaining profile is silently activated. Original pre-upgrade
provider rows may remain as migration backup data; see the deployment guide
before downgrading or handling a database backup.

The OpenAI provider uses the streaming OpenAI-compatible Chat Completions
protocol. Its Base URL is an API root such as `https://api.openai.com/v1` (or a
custom path prefix), not the full `/chat/completions` endpoint. Nuvyn appends
that endpoint itself. Chat workspace actions require function/tool calling;
some OpenAI-compatible gateways support text generation but not the tools
required for file actions, and Nuvyn reports that incompatibility instead of
silently continuing without tools. During chat, streamed tokens are forwarded
to the UI and persisted with the session.

API keys are sent only to the Nuvyn server, encrypted before SQLite storage, and never returned to the browser. Provider environment variables such as `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are not supported configuration paths.

See [Deployment Security](../deployment/security.md) for the master-key model.

If provider credentials were encrypted with the auto-managed key and
`data/.nuvyn-master-key` is unavailable, Nuvyn reports that the master key is
required. It does not generate a replacement key or modify the encrypted
credentials. Restore the original file from backup, or configure the matching
key through `NUVYN_MASTER_KEY` or `NUVYN_MASTER_KEY_FILE`. The runtime accepts
only the canonical Nuvyn key sources.

## Quick Prompts

With a document open, the assistant offers **Key takeaways**, **Find related notes**, and **Improve this note**. Without a document, it offers **Vault overview**, **Find notes to organize**, and **Organization plan**. Hover to preview the full prompt; clicking fills the composer without sending. Review it before sending.

Type `/` in the empty composer to call up these prompt templates, even after the conversation has started. Type part of a template name to filter, use Up/Down to select and Enter or Tab to insert, or click a template. Escape dismisses the menu. Inserting a template does not send a message.

Successful document reads and directory lookups appear in a single collapsed activity summary beneath the answer. Expand it to inspect individual calls and results. In-flight actions, failed calls, file mutations, and unknown tool types remain visible; failed results are never collapsed by default.

The prompts ask for concise, evidence-based answers, links to existing notes, and advice before file changes. They do not override server access controls or make protected Diary content available.

## Generate Document Properties

Document Properties has **Generate with AI** actions for Title, Summary, and Tags. They use the configured provider and current document body, including unsaved editor content. Generated values are drafts: review them and click **Save** to persist. Title generation changes the display title only, not the filename or document path. Tag suggestions merge with existing tags and deduplicate matches.

If you manually edit the target field while generation is pending, the AI result will not overwrite your edit. Switching documents or leaving the panel cancels pending requests. Managed Diary bodies are not supported by these actions.

## Test the Current Connection

Settings → AI includes a real, manual connection probe for the configuration
currently shown in the form. Choose a profile, enter a new API key or
keep the existing credential, set the Base URL and model, then click **Test
connection**. Opening Settings, changing a field, switching profiles, or
saving does not contact the provider automatically.

The probe tests the displayed provider, credential, Base URL, and model as one
configuration. A newly entered API key is used immediately without being saved;
when the API Key field is empty, Nuvyn reuses only that profile's saved key
for a read-only test. Unsaved Base URL and model values are also used. The probe
does not save these transient values or modify Settings. It makes a small
provider request, so a successful test may use a small amount of API quota.

The status is local to the Settings page and has four states:

- **Not tested** — the current form has not been checked.
- **Testing** — a probe is in progress.
- **Connected** — the exact displayed provider, credential, Base URL, and model completed a real Nuvyn-compatible probe. The result includes the provider, model, and latency.
- **Connection failed** — the probe did not complete successfully and can be run again.

Editing the name, protocol, API key, Base URL, or model invalidates an old Connected
status and returns it to **Not tested**. The same happens after saving or
clearing a key, so the status never represents an older configuration.

The probe is deliberately closer to a real Nuvyn chat request than to a simple
model-list lookup. OpenAI uses a small non-streaming Chat Completions request
with one harmless tool definition and `tool_choice: auto`; Anthropic uses the
equivalent minimal Messages request. A normal text response or a valid
tool-capable response is enough. The harmless tool is not a workspace mutation.

### Connection troubleshooting

- **Authentication failure:** check the API key or token and that the provider account permits the request.
- **Model unavailable:** confirm that the selected model exists for the configured provider. This status is used only when the provider explicitly identifies a model problem.
- **Connection failure:** check the network and Base URL. For OpenAI-compatible providers, use the API root, such as `https://api.openai.com/v1`; Nuvyn appends `/chat/completions` itself. A generic HTTP 400 or 404 can indicate a wrong endpoint, gateway prefix, or request shape rather than a missing model.
- **Connection timeout:** verify the Base URL and network path. The probe has a bounded timeout of about 10 seconds.
- **Tool/function-calling unsupported:** the OpenAI-compatible endpoint may support plain text generation but reject the tool capability Nuvyn needs for workspace actions. Use a provider or model that supports tool/function calling.

Provider errors are sanitized before they reach the browser, and API keys are
redacted from visible error messages.

## Chat and Context

Each Note has one persistent AI thread keyed by its stable document identity, so renaming or moving a Note keeps its conversation attached. When no Note is open, the assistant uses a separate workspace thread. The interface does not expose a session history picker.

Raw user messages, assistant replies, and tool-call records remain in SQLite. As a thread grows, Nuvyn compacts older turns into a working summary for model requests while keeping the raw transcript for recovery. The thread API and panel load only messages after the latest compact checkpoint, capped at the most recent 40 messages; older raw messages are not sent to the browser.

At Send time, Nuvyn captures the active workspace view rather than assuming the route is current. The context can be:

- the live editor buffer, including unsaved text and external-conflict state;
- a History or diff view;
- a browser-local Recovery draft and, when relevant, the disk version.

You can attach additional vault documents from the composer. Attachments are path references; the model reads them with a server tool if needed. The live workspace snapshot is used for that request only and is not copied into the stored chat message.

## File Tools

The model can call `read_file`, `list_files`, `create_file`, `write_file`, `patch_file`, `delete_file`, `rename_file`, and `update_metadata`. Tool calls take effect when the server executes them; there is no transactional rollback for earlier successful calls if a later call fails or the response is stopped.

All paths are vault-relative and server validated. Mutation tools share the editor's atomic-write and lifecycle rules. When the active document is dirty, read-only, stale, externally conflicted, or no longer has the expected identity, the server rejects an unsafe mutation instead of applying it blindly.

Review tool-call cards and History changes after an AI-assisted edit. Create a Git version only after the result is acceptable.

## Troubleshooting

- **Not configured:** save a key for the active provider in Settings.
- **Master-key error:** restore the exact key that encrypted the stored credentials. If the key is permanently unavailable, use Settings → AI → Forget the affected provider API key and confirm the destructive action. This removes only that provider's encrypted credential; Nuvyn never clears or replaces credentials automatically. After all unrecoverable provider credentials are explicitly cleared, a new API key can be saved and a new fallback key will be created.
- **Tool rejected:** save or resolve the active workspace state, then ask the model to re-read before retrying.
- **Provider error:** verify the selected model, network access, and API account. For OpenAI-compatible providers, verify that the Base URL is the API root (not `/chat/completions`) and that the endpoint supports streaming Chat Completions and tool/function calling.

## After upgrading from provider slots

Existing Anthropic and OpenAI slots are imported with their saved fields and
original active-protocol selection. Missing keys do not discard saved models
or URLs. If credentials are unavailable, metadata remains visible along with
a safe recovery code. Restore the original master key; for a failed historical
format conversion, click **Retry** after restoring it. Explicitly clearing a
credential is permanent and should only be used when you intend to replace it.
Do not create a replacement master key while unrecovered encrypted keys remain.

## Speech services

Open **Settings → AI → Speech services** to configure MiniMax or an
OpenAI-compatible audio API. Speech Profiles are separate from model profiles.
Choose independent defaults for Note read-aloud and Ledger voice input; a
profile can support one or both. Enter the API root, not a full audio endpoint.

Save before testing. Use the play button beside **Voice** to preview a fixed
sample, or **Test transcription** to send a synthetic clip. The confirmation
shows the destination and warns of possible API usage. Neither test sends a
note or recording of yours, sets a default, or grants read-aloud consent.
If the browser blocks autoplay, click play again without generating new audio.

Leave **API Key** blank to keep it, or select **Clear key** and save to remove
it. A different destination needs a new key or explicit clearance. Revoke
read-aloud consent in Speech services or in the editor for a different
previously authorized profile. MiniMax supports the pronunciation dictionary;
the OpenAI-compatible adapter reads unmodified text. See the
[Speech Service notes](../architecture/speech-final-closure.md) for limits.
