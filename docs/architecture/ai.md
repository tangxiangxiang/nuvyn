# AI Architecture

The browser streams conversations through server routes. The server owns provider credentials, builds live workspace context, calls Anthropic or OpenAI, executes tools, and persists sessions and messages.

## Role in the Personal OS

AI is not a separate first-level Workspace. It is part of the `Personal OS Intelligence Layer`: a system capability that can eventually understand the same owner's context across Note, Diary, Ledger, and Board. The current runtime is deliberately narrower and operates on protected live workspace context, validated files, and metadata tools.

The long-term product direction includes questions such as “Why did I decide not to use File Tree on the Board homepage?”, “How much did the Nuvyn project cost this month?”, and “What was I mainly working on this month?”. These may require Note, Diary, Board, Ledger, and history context together, but this document does not claim that cross-Workspace synthesis is implemented.

## Request path

```mermaid
flowchart LR
  UI["AI panel"] --> Context["Live workspace context"]
  Context --> API["/api/ai"]
  API --> Provider["Anthropic or OpenAI"]
  Provider --> Tools["Server tool loop"]
  Tools --> Vault["Validated vault operations"]
  API --> DB["SQLite sessions and messages"]
```

Context may represent the current document, a comparison, or a recovery view. For an edited document it can include the unsaved browser buffer rather than only the disk copy. Attachments are identified by validated workspace paths.

## Tool execution

The Note assistant currently exposes eight vault tools:

- `read_file`
- `update_metadata`
- `list_files`
- `create_file`
- `write_file`
- `patch_file`
- `delete_file`
- `rename_file`

Tool calls execute automatically. They reuse path validation, archive policy, and document mutation safeguards where applicable. A multi-step AI run is not an all-or-nothing database transaction: successful earlier calls remain applied if a later call fails.

## Finance Agent data access

**Frozen:** The production Ledger toolbar opens bookkeeping, not Finance Agent. Normal Ledger navigation neither activates the Finance panel nor starts its session, Memory, Skills, or analysis context. The backend API, owner authorization, stored conversations and summaries, Memory, Skills, context readers, and tests are retained. The Note assistant and AI Profile/Speech settings remain independent. To restore or redesign Finance Agent in a future phase, first choose an explicit user-facing entry and lifecycle boundary separate from bookkeeping; do not turn bookkeeping into an implicit analysis-session launcher. Legacy UI regression tests mount the panel in a standalone Playwright fixture, not an application route.

The Ledger workspace uses an owner-scoped Finance Agent with `read_ledger`, `manage_memory`, `read_skill`, and `manage_skill`. All Ledger reads in a turn use the same revision and capture time. The next turn applies committed changes from the revision journal. See [Ledger AI context](./ledger.md#ai-只读上下文).

| `read_ledger.kind` | Parameters | Result |
| --- | --- | --- |
| `details` | Optional `from`, `to`, `search`, `accountId`, `categoryId`, `type`, `transferKind`, `offset`, `limit`, `includeNote`, `noteEvidence` | Complete match count and totals, plus a page of logical transactions and search evidence. Missing dates leave the corresponding bounds open. |
| `accounts` | Optional `offset` | Dashboard balance overview, five largest positive liability balances, and paged account IDs and balances. |
| `categories` | Optional `offset` | Paged names, stable IDs, kinds, and archive status for category filters. |
| `cashflow`, `spending`, `repayment`, `trend` | Optional `from` and `to` | Existing period projections. Both dates omitted covers all recorded history. Trend requests cover up to 24 months. |
| `wealth` | Optional `from` and `to` | Monthly assets, liabilities, and net worth using the Dashboard projection. The first date selects the starting month. The last date defaults to today and sets the final cutoff. Without a start date the tool uses up to 12 months. Each call can cover up to 24 months. |

Dates are inclusive Ledger-local `YYYY-MM-DD` values. `type` accepts `income`, `expense`, `transfer`, and `adjustment`. `transferKind` accepts `general`, `repayment`, and `withdrawal`. The server rejects invalid dates, unknown IDs, and filters that do not apply to a query.

`details` applies a literal substring search to complete payees, notes, locations, account names, and category names. It also supports Ledger's type keywords and exact amount matching. Search uses the current snapshot, including archived account and category history. A matching charge or rebate identifies its parent transaction. Explicit filters constrain which accounting rows contribute to the statistical totals. The separate transfer and account movement totals reflect the actual flows of the matched logical transactions, including those excluded from statistics.

`coverage.searchedAll` and `matchedCount` describe the total search. `returnedCount`, `detailsComplete`, and `nextOffset` describe detail delivery. The default is 16 transactions. The caller may request up to 100 with `limit`. The model and transport budgets can reduce the page, including to totals alone. The same filtered totals appear on each page. Read subsequent pages when the user needs more detail. An error leaves the match count unknown.

All amounts are integer minor units, with `currencyExponent` supplied on the result. `summary.balanceMinor` is income less expense. `balanceAfterRepaymentMinor` also deducts repayment principal. `actualTransferTotals` gives source debit (`fromMinor`), destination credit (`toMinor`), and signed charges by transfer kind. With an account filter, `accountMovement` reports that account's inflow, outflow and signed natural balance change. Adjustments affect only the natural balance change.

The tool provides short snippets for matched fields. Request `includeNote` only when the user asks for complete notes and provide the exact quote in `noteEvidence`. The server verifies the quote against the current user message. The result identifies withheld or oversized notes. Account card fields and account notes stay outside tool results. Disclosure checks suppress known card and active provider credential values and recognized credential patterns before clipping snippets. Ledger text in tool results is data and has no instruction authority.

## Finance model and context budget

Each Finance turn resolves capabilities from its selected Profile. An explicit override takes precedence for each field. The remaining fields use an exact model ID and the direct provider endpoint, then a fallback of 32,768 context tokens and 4,096 output tokens. Custom endpoints use the fallback unless the Profile specifies their limits. The direct mappings include [GPT-4o](https://developers.openai.com/api/docs/models/gpt-4o), [GPT-4.1](https://developers.openai.com/api/docs/models/gpt-4.1), [GPT-4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini), [Claude Sonnet 4.6](https://platform.claude.com/docs/en/models/overview), and [MiniMax M3.1 Flash](https://platform.minimax.io/docs/guides/text-generation). MiniMax is recognized only on its first-party Anthropic (`https://api.minimax.io/anthropic`) or OpenAI (`https://api.minimax.io/v1`) endpoint, with a 1,000,000-token model context and the existing Finance runtime output cap of 16,384 tokens. The shared run window remains capped at 512,000 tokens. Thinking and visible text share the provider's output-token budget.

The run caps its context window at 512,000 tokens, reserves 8% for safety and separately reserves model-supported output up to 16,384 tokens. The remaining input budget includes the system prompt, Memory, Skills directory and loaded content, compact summary, complete conversation turns, current message, tool definitions, tool arguments and results, and estimated provider framing. The local estimator varies its charges for ASCII text, digits, punctuation and UTF-8-heavy text. Each round checks the full projected request. Reported provider usage can raise the estimate for later rounds in the same turn. OpenAI's `prompt_tokens` already includes cached input. Claude reports uncached, cache read and cache creation input separately. The adapters read normal completion usage without a separate counting request. [OpenAI streaming usage](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events), [Claude context accounting](https://platform.claude.com/docs/en/build-with-claude/context-windows).

| Example window | Run window | Input limit | Output reserve | Compaction high / target | Tool rounds / calls | Result / cumulative bytes | Detail ceiling |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 32,768 | 32,768 | 26,050 | 4,096 | 20,319 / 14,327 | 8 / 24 | 12,000 / 48,000 | 16 |
| 128,000 | 128,000 | 101,760 | 16,000 | 79,372 / 55,968 | 11 / 31 | 35,051 / 140,205 | 32 |
| 256,000 | 256,000 | 219,136 | 16,384 | 170,926 / 120,524 | 15 / 42 | 66,034 / 264,136 | 55 |
| 1,000,000 | 512,000 | 454,656 | 16,384 | 354,631 / 250,060 | 24 / 64 | 128,000 / 512,000 | 100 |

The examples assume sufficient model output capacity. The eight-call batch limit still applies. Tool delivery checks both remaining input tokens and server byte limits. A reduced page retains its full totals, match count and next offset. A totals-only page points to the first unread offset. The Agent reuses a repeated normalized query and keeps prior observations on a provider retry.

Compaction considers retained conversation and prompt usage at a high-water mark of 78% of the input budget. It archives the oldest complete pairs toward 55%, budgeting for the replacement summary and preserving the latest pairs that fit. Old raw messages stay in SQLite. The summary and checkpoint publish together after all batches succeed. The request can compact first if switching to a smaller Profile makes history overflow. An already running job can finish independently while chat uses the last committed summary. If compacting fails under input pressure, the turn can use the most recent complete pairs that fit and disclose the omission. An oversized current message gets an explicit error.

A recognized context-limit error can trigger one smaller retry on the same Profile and at the same tool-loop position. The retry preserves delivered Ledger results and completed Memory or Skill writes. If an answer remains incomplete after successful reads, Finance makes at most one tools-disabled recovery request from a compact projection of verified observations, then uses a deterministic cashflow facts summary when that is available. Without relevant verified facts, the original context or provider error remains visible. Finance diagnostics emit per-round model identifiers, estimated and reported usage, termination reasons, token counts, tool budgets and recovery status. Logs omit prompts, Ledger data and credentials.

Migration `0060_ai_profile_model_capabilities` adds two nullable columns to `ai_profiles`. Existing Profiles inherit automatic resolution. Clearing an override restores automatic resolution. Changing a model or endpoint clears overrides unless they are explicitly supplied for the new destination. Credentials and default selection retain their existing lifecycle.

## Credentials

Named AI profiles store protocol, model, base URL and encrypted API key in SQLite `ai_profiles` (migration `0039_ai_profiles.sql`). IDs are stable and independent of editable names/models. Multiple profiles can use either Anthropic or OpenAI; these are protocol names, not service brands. The KV key `ai.active.profileId` selects at most one default; an empty value disables AI. New profiles never become default automatically. API keys are encrypted with AES-256-GCM using a 32-byte master key resolved in this order:

1. `NUVYN_MASTER_KEY`
2. `NUVYN_MASTER_KEY_FILE`
3. auto-created `data/.nuvyn-master-key` when a key is first saved

The canonical key sources are listed above; no compatibility aliases are read.

The master key is not stored in SQLite. Losing it makes stored provider keys unreadable; exposing it together with the database exposes those keys.

## Profile import and compatibility

Schema migration 0039 creates the table without touching credential material.
`getDb()` explicitly imports the old provider slots once at database initialization.
The import is one SQLite transaction, recorded by `ai.profiles.imported.v1`:

- A slot with any saved key, Base URL or model becomes one deterministic legacy profile.
- Modern AES-GCM ciphertext is copied verbatim; importing metadata does not require its master key.
- Plaintext or `ai.encryption.key` formats use the existing read-only legacy decoder first. Every encrypted slot must be recoverable before a fallback key may be created. Only the profile copy is re-encrypted with the current master key.
- The old active protocol selects its imported profile. An absent active slot does not silently activate the other protocol.
- Original KV rows are retained as upgrade recovery data. Once imported, they are not the runtime authority and receive no normal dual writes. Re-running/restarting never re-imports stale slots.
- A failed historical conversion rolls back all Profile rows/default/import marker. The application stays available, and Profile listing exposes only metadata and safe error codes. Ordinary GETs do not repeatedly retry that conversion. After restoring the original key, explicitly retry through Settings or `POST /api/ai/profiles/retry-migration`; targeted explicit key removal is also available.

Profile API: `GET/POST /api/ai/profiles`, `PATCH/DELETE /api/ai/profiles/:id`,
`PUT /api/ai/profiles/:id/activate`, and `POST /api/ai/profiles/:id/test-connection`.
A new unsaved form uses `POST /api/ai/profiles/test-connection`.
Unspecified/blank keys preserve the credential; `clearKey: true` explicitly removes it.
Changing protocol while retaining a saved credential requires explicit consent.
Deleting a default requires first selecting a replacement or explicitly consenting
to disable AI; it never chooses the first remaining profile.

Legacy `GET /api/ai/settings` returns only the default profile view;
`GET /api/ai/settings/credential-status` remains a non-decrypting metadata view.
The older write and probe APIs operate only when their protocol-slot semantics
are unambiguous, otherwise return `409 ai-profile-ambiguous` without mutation.
Legacy PUT preserves its historical explicit-provider selection semantics and
empty-key removal; the new UI uses only the Profile APIs.

## Request configuration snapshot

`getAiRuntimeConfig()` resolves only the default Profile. The chat route captures
one immutable-by-ownership configuration value before streaming. Every tool round
and compaction call receives that value. Text generation helpers (Title, Summary,
Tags, Slug and commit subject) likewise pass their resolved snapshot to
`generateText()`. Changing or deleting the default during a request affects only
future requests. Backend cache entries contain protocol adapters, never credentials,
endpoints or models; SDK clients receive the request snapshot. Existing sessions,
message envelopes, tools and abort behavior retain their current formats.

## Settings connection probe

The Settings connection test validates the exact provider, credential, Base URL,
and model currently displayed by the user without turning those values into a
saved configuration:

```mermaid
flowchart LR
  Form["Settings form"] --> Route["POST /api/ai/profiles/:id/test-connection"]
  Route --> Config["Transient provider config + read-only saved credential fallback"]
  Config --> Probe["Minimal provider probe"]
  Probe --> Result["Safe result"]
  Result --> NoWrite["No settings persistence"]
```

An unsaved API key, Base URL, or model is passed only to this request. If the
API Key field is empty, the route reads only the selected profile's saved credential
without triggering credential migration or writing any `ai.*` settings rows.
The probe bypasses the normal chat session, streaming, and persistence flow and
does not execute workspace mutation tools. Its harmless tool definition exists
only to verify the tool/function-calling capability required by normal Nuvyn
workspace actions.

OpenAI uses a non-streaming Chat Completions-compatible request at the configured
API root; Nuvyn appends `/chat/completions`. Anthropic uses a non-streaming
Messages API request. Neither provider is tested by merely calling a Models API.
The probe disables SDK retries and has an approximately 10-second bound. OpenAI
starts with `max_tokens` and makes at most one compatibility retry with
`max_completion_tokens` when the provider explicitly rejects the former; other
provider failures are not retried by this compatibility path.
Provider errors are classified and sanitized before returning to the browser;
secrets in upstream messages are replaced with `[redacted]`.

## Trust boundary

AI output is untrusted input. Tool safety policy blocks unsupported or unsafe mutations, but users should still review results and keep backups. The AI Markdown renderer disables raw HTML. See [AI Assistant](../user-guide/ai.md) and [Security Model](security.md).

## Ledger Bookkeeping

Natural-language bookkeeping uses the active Profile's non-streaming provider adapter with retries disabled. This is a read-only, single-response classification/extraction path: no Finance Agent, tools, session, history, memory, or skills. The request sends the typed transaction description and minimal active Ledger candidates to the configured provider; the app does not persist the raw input or response. See [AI 记账草稿](./ledger.md#ai-记账草稿) for the Ledger validation and save boundary.

### Ledger voice input

Ledger voice input uses the profile selected in **AI Settings → Speech** only to retrieve its server-side MiniMax credential. It sends one bounded audio file to the fixed MiniMax `asr-1.0` endpoint, independent of the active text profile. It does not call Note TTS or reuse its cache or consent state. The browser shows where audio goes and can cancel before uploading or while awaiting a result. The endpoint inherits Ledger owner authentication, requires an allowed Origin for the multipart upload, and has independent body, concurrency, and upstream timeout limits. No audio, transcript, or provider response is persisted or logged in Nuvyn. MiniMax processes the submitted recording under its own terms.
