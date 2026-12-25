# Ledger Exchange v1 — Phase 1, 2 & 2.1

Status: read-only exchange export, strict change-set validation and read-only import planning/preview are implemented. No apply/write endpoint, preview UI, data replacement or schema migration. Exchange is for reorganizing an existing Ledger, not backup/restore, external bank statements or AI Agent operation.

## Current sources and limitations

| Authority | Role |
|---|---|
| `server/ledger/analysisExport.ts`, `shared/ledgerAnalysis.ts` | Analysis export v1 is an owner-only, deferred read snapshot. It exports active accounting rows, names, account balances and deduction items; repayment rebates become signed expenses for analysis. It omits deleted rows, complete category catalog, budget rules, recovery batches and project references. It is not a round-trip format. Existing API/UI stay unchanged. |
| `domain.ts`, `repository.ts`, `service.ts`, `projections.ts`, `balance.ts` | Stable IDs and versions; stored atomic signed-by-type facts, authoritative Ledger validation, balance/cashflow/group semantics. |
| Migration 0053, 0059, 0085, 0087, 0088, 0090 | Revision journal, deletion batches, deduction JSON, historic location, stable project links and current budget rule. The AI revision journal is bounded and does not cover every dependency of an exchange, including budget and project associations. |
| Instance migration `server/migration/database.ts`, `pairing.ts` | Verified full snapshots preserve authoritative SQLite tables, stable IDs, storage lineage and ledger history. Exchange does **not** replace instance packages and deliberately omits unrelated tables, credentials, replay bodies, UI icons and card numbers. |

Ledger income deduction items have **only** `id`, `name` and `amountMinor`. There is no deduction-specific note column; the transaction note remains editable. Repayment rebates are positive stored income companions in the interest *expense* category, not ordinary income. Withdrawals with deducted fees store net transfer principal plus the separate fee. Adjustment amounts are signed deltas.

## Decision: B, immutable baseline plus minimal change set

| Dimension | A: edited full ledger | B: baseline + change set |
|---|---|---|
| Integrity | Every field/row must be checked, including incidental edits and omissions | Explicit field allowlist; no representation of insert/delete, amount or account reassignment |
| AI reliability | Model must reproduce every transaction and ID exactly | AI copies base identity, then emits only intended changes and stable IDs |
| Size/context | Full dataset repeated in output | Full baseline read once; output grows with changed objects; input can be segmented with the same baseline |
| Concurrency | Row diff plus global stale check | Same global stale check and explicit expected versions for every targeted record |
| Review | Potentially enormous before/after comparison | Review only effective changes, including explicit mapping expansion |
| Replay | Harder to identify intentional edits vs stale copy | Strict baseline compare; after successful mutation revision/versions change, old proposal is stale |
| Complexity | Two authoritative-looking ledgers, ambiguity when rows missing | One source of truth plus a small typed proposal; requires mapping planner |

B selected. An unchanged baseline is never an instruction to write. Exported data may be sent to an AI only by the owner; the file contains financial records including trash and descriptions and is sensitive, even without credentials. AI receives no database access. Treat its output as hostile input.

## Snapshot envelope and ordering

`GET /api/ledger/exchange-export` returns a JSON object under the existing owner guard with `Cache-Control: no-store`; no client UI; Phase 2 also exposes the separate read-only preview endpoint below. `serializeLedgerExchange` produces a pretty-printed UTF-8 JSON file. Format is `nuvyn-ledger-exchange`, version integer `1`. Types: `shared/ledgerExchange.ts`. Validator: `server/ledger/exchangeValidation.ts`.

| Field | Content and semantics |
|---|---|
| `format`, `version`, `exportedAt`, `fingerprint` | Protocol discriminator, strict version, ISO UTC export timestamp (informational), SHA-256 baseline |
| `state.sourceLedgerId` | Domain-separated SHA-256 of the existing persisted storage-pairing UUID; no raw UUID, path, session or key; paired migrated copies with the same lineage intentionally match |
| `state.revision`, `settings` | Existing repository transaction revision, base currency/exponent, business timezone, account-creation marker, version and timestamps |
| `accounts` | Stable ID, name, type/nature, opening amount/date/currency, current natural balance, note, archive time, version/timestamps; sorted by ID; no card number or icon |
| `categories` | Complete active/archived catalog: stable ID, name/normalized name, kind, system key if present, isDefault/protected, sort order, archive time, version/timestamps; sorted by ID |
| `transactions` | All retained atomic rows, active and deleted; stable ID, type/amount/occurredAt, location/note/payee if applicable, category/account(s), group ID and transfer kind/fee mode, deductions in original order, adjustment fields, exclusion flag, deletedAt, version/createdAt/updatedAt. No logical UI bundle total or converted negative rebate row. Sorted by ID. |
| `budget` | Effective global startDay (existing default 1 when absent), all default/independent period amounts, including null and unresolved overrides; ordered by kind/cycleStart |
| `recovery` | Retained deletion batch identity/root/time/count, member transaction ID/batch ID/deletedVersion; ordered by respective primary ID. Legacy detached deleted companion tombstones are legal and kept, not silently repaired. |
| `projectReferences` | Only kind=ledger references, project ID/transaction ID/link creation time, including deleted targets still linked; ordered by pair; no project name, private Diary counts or other records |
| `checks` | Authoritative all-active-row income, signed expense and repayment principal using `projectLedgerStatistics`, respecting independent exclusion flags. Each account also carries its current natural balance via `deriveCurrentBalance`. No claim that global totals alone prove correctness. |

All money is integer minor units, not decimal currency. Safe integers only. Numeric JSON tokens must be canonical whole integers (no fraction, exponent, or rounded tokens) on the server text parser. Negative values permitted where the model permits them: adjustment, balance, net expense. Net income + deduction sum gives gross by the existing deduction rules; do not persist a second gross field. Amounts beyond the existing checked aggregate range fail closed, never round. No new dependency.

## Baseline and concurrent changes

- Snapshot begins with the existing settings read inside one **deferred SQLite read transaction**. Categories, account versions, revision, all transaction rows, exclusions, budget, recovery and project references are read under the same SQLite snapshot; current balances and totals are computed from those exact rows. WAL can admit concurrent writes but they cannot mix new data into an earlier snapshot. No cache or network I/O inside read.
- Source identity is the DB-side storage pairing lineage. Independently enrolled stores cannot collide merely because their contents or revision are equal. Unenrolled stores and pending/invalid pairing metadata refuse exchange export; no implicit enrollment or generated identity. This does not perform filesystem pair verification; the existing storage/instance migration gates remain authoritative. A verified full restore preserves the lineage. A byte-identical clone of the same paired ledger is intentionally the same lineage, not an independently enrolled store. If later product requires clone distinction, consider explicit user-approved identity lifecycle, not a fabricated path ID or automatic migration.
- SHA-256 input is UTF-8 string `nuvyn-ledger-exchange:1\n` followed by canonical JSON of `state`: recursively lexicographically sort object keys by JS UTF-16 code units, preserve array order, JSON primitives with standard JSON.stringify (no whitespace). Export sorts collections deterministically by their identifiers/compound keys; deduction array order is semantic. The timestamp is excluded; identity, revision, versions, every exported fact and invariant input are included. Source hash prefix is `nuvyn-ledger-source:1\n`.
- State digest catches deletion/purge, archived entities, version changes, category edits, deductions, exclusion flags, budget rule/overrides and project reference changes even where the AI journal does not advance. Versions also detect normal updates to omitted presentation/card fields. No guarantee to detect unauthorized direct SQL changes to non-exported presentation fields that bypass versions; these fields must remain untouched by the future importer.
- `verifyLedgerExchangeSnapshot` checks strict schema, discriminators, supported currency/date/timezone, canonical amounts, distinct IDs and reference relationships, active transfer group integrity with the existing `transferCompanion` authority, fingerprint and independently recalculated account balances/totals. Digest is **not a signature**; an AI can recompute it, so supplied snapshot/checks are never authoritative.
- Future preview must reconstruct a fresh server snapshot and invoke `assertLedgerExchangeBaseline` against the proposal's reference. Before confirmation, again read the *real* current state within one `runLedgerWrite` immediate transaction, compare source and fingerprint, revalidate expected versions and approved plan. Never accept a client-supplied 'current' baseline. Version/revision can be insufficient after a physical restore, hence full content digest. Conflict rejects entire proposal; export a fresh baseline, no guessed rebase. Successful changes increment existing versions/revision; exact stale file rejects on replay. Empty/no-op proposals must not increment versions and can be rejected as no-op; later replay receipt is optional only if necessary, not a separate durable journal in Phase 1.

## Proposal v1 and field policy

Format `nuvyn-ledger-changeset`, version 1; `baseline: { sourceLedgerId, fingerprint }`; `changes` and `categoryMappings` arrays required. Each change has `kind`, `id`, `expectedVersion`; account/category changes have only a new `name`; transaction changes have a nonempty `fields` object. No unknown keys. Deduction name edits are `deductionNames: [{id,name}]`, never raw deductions or money. Mapping is `{fromCategoryId,toCategoryId}`. Reject duplicate targets, self-maps, multiple outgoing mappings, chains/cycles. Multiple distinct sources may map to the same existing destination. The baseline itself remains read-only.

| Field / record | Allowed proposal | Contextual restrictions enforced by Phase 2 |
|---|---|---|
| Account | name | Live existing account/version, including archived as permitted by existing account PATCH. No account note/card/icon change. |
| Category | name | Existing active non-default/non-system category; normalization and same-kind unique constraint per service. No create, delete, kind change or archive. |
| Transaction | payee, location, note, categoryId | Only live logical record; income/transfer cannot propose location, even if a historical location exists. Adjustment has no payee/category. Archived-account PATCH whitelist unchanged (income/transfer: payee/note; expense: location/payee/note; adjustment: location/note). Existing text limits and historic over-limit note rule. |
| Standalone income deductions | name by stable item ID only | No names on grouped rebate; item must already exist, retain item ID, amount, size, order, net and gross. Use existing integer + deduction validators; reconstruct PATCH from live data. Archived financial fields remain forbidden. No dedicated item note exists. |
| Grouped companion | none directly | No separate organizational edit or category mapping of companion. Parent may propagate existing note/location and version semantics; protected category/identity/fee remains unchanged. |
| Category mapping | source and destination ID only | Expand eligible existing standalone transactions against the live baseline, destination active and same kind; no hidden member or deleted record and no archived-account financial edit. No implicit delete/archive of source category, no overwrite of default/system names. If any affected record is blocked or conflicts with a per-record category edit, show and reject the mapping until user provides an unambiguous plan. |
| All other fields | forbidden | Includes ID/version as value, type, amount, time, currency, opening state, account links, group ID, principal/fee/interest/rebate, exclusion, deletedAt, archivedAt, budget, projects and creation time. Versions are preconditions and server-managed, not values. |

Phase 2 performs structural and contextual validation, conflict handling and mapping expansion. Do not interpret successful preview as permission to mutate. The existing service remains the authority. No new fields, table, bulk write or authorization path.

## Financial reconciliation contract

Before/after immutable facts must match, independently of allowed descriptions and the allowed category reassignment. Implemented `assertLedgerExchangeFinancialFactsUnchanged` compares exact protected rows, including stable membership and ordered deduction IDs/amounts, not merely a sum. It permits metadata and service-managed version/time changes on eligible rows, but preserves deleted rows, protected category names, all group financial fields, account opening data, exclusion flags, budget configuration, recovery and project links. It is a necessary postcondition, not an approval or a complete diff validator. Phase 2 must additionally verify **only approved fields** actually changed, all expected version increments occurred, and no omitted storage fields changed.

| Invariant | Authoritative mechanism for Phase 2 reconciliation |
|---|---|
| Per-row amount/type/account direction and business date | Exact immutable comparison including occurredAt and Ledger timezone (never browser timezone). |
| Debit/credit or liability account balance and per-account monthly movement | Account current check + `transactionEffectForAccount`, actual per-account natural balance effects grouped by Ledger-local month (including adjustments), for all active rows; compare by stable account ID. Matching every movement input prevents offsetting errors. |
| Group member ID, parent, signed interest/rebate/fee and principal | Exact atomic rows and existing `transferCompanion` validation; no duplicate logical entries. |
| Deduction gross, deduction total, net | Existing `validStoredIncome` / deductionTotal, amounts and ordered IDs; no floating-point conversion. |
| Income, net expense and repayment principal, by month and total | Existing `projectLedgerStatistics`, Ledger local period projection; compare stable aggregate values irrespective of categories. |
| Budget cycle total expense | Existing global `naturalBudgetCycle` / `projectLedgerBudgetExpense`; date, amount, exclusions and rule/overrides immutable. Category breakout may change and belongs in the preview. |
| Activity logical transaction count | Existing `readLedgerHomeActivity` / `readLedgerActivityYear`, same as-of instant and visible dates, original group/exclusion/delete flags unchanged. No new Activity counting logic. |
| Projects and recycle/archived history | Exact reference, batch/member and archive/deletion identity and timestamps, not merely counts. |

Phase 1 tests prove financial fact comparison rejects offsetting row errors even when totals and balances match, and existing monthly movement, budget/Activity outputs remain equal after allowed organizational service patches. Phase 2 checks affected month/cycle projections, all account-month effects and all active years; do not infer permission from successful checksum or equality of a projection.

## Examples and rollout

- [ledger-exchange-v1.json](examples/ledger-exchange-v1.json): synthetic service-created Ledger; includes Chinese text, deductions, repayment/rebate, withdrawal fee, ordinary transfer, adjustment, archive, exclusion, trash, budget and project references.
- [ledger-changeset-v1.json](examples/ledger-changeset-v1.json): matching synthetic baseline; change only an account name and transaction labels/notes. Never import this synthetic data into production.
- An example explicit mapping in an AI proposal: `"categoryMappings": [{"fromCategoryId":"<existing source ID>","toCategoryId":"<existing target ID>"}]`. Copy real IDs from the baseline, not these placeholders.
- [ledger-import-preview-v1.json](examples/ledger-import-preview-v1.json): actual Phase 2 output from the matching Phase 1 synthetic database and proposal, fixed as-of for reproducibility. Account rename, payee/note edits and a deduction-label rename; the unit test regenerates the plan and checks the complete example.

## Phase 2 — Import Planner (read-only)

### Input, limits and protocol

`POST /api/ledger/exchange-preview` accepts the raw change-set JSON document as `application/json`, under the same owner authentication/CSRF middleware as existing Ledger routes and `Cache-Control: no-store`. It does not accept a supplied baseline snapshot, account balance, statistical assertion, plan or apply instruction. Authentication precedes any body parsing or Ledger snapshot. No import apply/commit/reset/recovery endpoint exists.

The shared bounded body reader checks declared Content-Length and accumulates at most 2 MiB of the actual stream, including chunked requests; malformed UTF-8 is rejected by fatal TextDecoder. A bounded lexical scan precedes native JSON decoding: decode object keys as JSON strings, reject repeated decoded keys (including escapes), `__proto__`, `constructor`, `prototype`, depth excess, invalid lexical numbers or syntax. Native JSON.parse remains the object decoder. Require plain object shape/exact keys, positive expected versions, supported version, safe canonical integer tokens and ID length ≤128 for proposals. No new JSON dependency. Duplicate-source/self/chained/cyclic mappings fail. This replaces the Phase 1 last-key-wins limitation for both exchange text parsers.

| Bound | Value / rationale |
|---|---|
| Request bytes / nesting | 2 MiB / 16; no unchecked complete read or unbounded recursion |
| Direct changes / mappings | 1,000 / 100 |
| Fully expanded target changes | 1,000 across all kinds; companion changes are derived, not independently submitted |
| Retained transactions / source SQLite pages | 10,000 / 128 MiB (Phase 2.1 measured guard; was 64 MiB). All retained rows, including deleted. This uses physical `page_count × page_size` including freelist pages and checks actual serialized byte length before clone construction. Large stores fail explicitly with HTTP 413, never partly validate. The DB-size limit still includes unrelated tables because the temporary clone preserves the real schema. |
| Complete plan JSON | 8 MiB actual UTF-8 bytes. All differences, aggregate, mappings, execution order and no-ops are returned in full; no server pagination or preview cache. The route sends the exact already-size-checked JSON, without a second serialization. |

Phase 2.1 synthetic tests are reproducible with `node --expose-gc --import tsx scripts/benchmark-ledger-import.ts <count> <edits> <targetMiB:0|32|64|128|256> <live|free|mapping|near-response|over-response|wal-race> <repeats>`. Zero target uses in-memory DB; larger tests use isolated WAL files containing generated Board scenes. See [Phase 2.1 closure](ledger-import-phase2.1-closure.md) for measured memory and latency, including rejection at the limit, realistic freelist sizes and a 10k-row + ~128 MiB combined case. These limits are not proof of production scalability; a change-set cannot be silently split and applied by Phase 3: successful application changes the strict baseline; export again.

### Planning and execution order

1. Parse and canonicalize the proposed changes (sort by kind/ID, deduction-name ID, mapping source ID). Take a deferred SQLite read transaction: check page/record limits, read actual Phase 1 snapshot, compare source/fingerprint separately, serialize the same database snapshot including committed WAL pages. No client-supplied conclusions.
2. Open an independent memory-only SQLite database from the serialized bytes. For a WAL database, normalize header read/write version bytes 18–19 in the private copy to rollback format for SQLite deserialization; never write the live file. Foreign keys on, memory temp store. Release the source-image buffer reference after the native clone makes its own copy; collection need not occur immediately. Check the clone's complete exchange fingerprint equals the original snapshot.
3. Expand category mappings by stable IDs (same kind, available destination; archived source is allowed). Source and target metadata, names, IDs and protection stay unchanged. Default/system categories may contain normal standalone transactions; existing Service allows reclassification of those. Internal companions and deleted records are **outside** scope, counted separately; never reassign a companion. Any in-scope blocked record or any direct category proposal to that record rejects the whole map, even if the same target was proposed. No implicit priority. Direct non-category edits merge into that record's single PATCH.
4. Check target identity and expected version against live snapshot. Reconstruct typed PATCHes with the existing domain parsers and actual Service; deductions rebuilt from original ordered items and checked gross amount. For account/category name changes, use Service validation including archive and protected category rules. For category renames, precheck final normalized same-kind identities, order moves into currently free names, reject swaps/cycles requiring a temporary name. Execute accounts, legally ordered categories, then transactions in deterministic ID order. Any invalid record rejects the entire request; no partial success.
5. Validate no-ops via the actual Service in private savepoints, roll back those savepoints, and record no-op without advancing versions. Run effective changes through real Service on the clone. For a grouped parent, the existing Service updates companion note/version; record those derived changes, preserve companion location, payee, category, identity and charge amounts. No IDs can be generated during simulation.
6. Verify immutable facts via Phase 1 exact comparator. Independently assert each allowed field matches the normalized requested target, each other public field is byte-equivalent under canonical JSON, each changed record has exactly version+1 and the single captured timestamp. Compare raw authoritative Ledger tables, all project references, project metadata and settings by primary key/allowed storage-column set (including fields omitted from Exchange, such as account card number/icon). Reject unexpected table/row/column changes. Simulation-only revision journal may gain entries solely for authorized/derived record identities; original retained entries unchanged apart from normal retention.
7. Compare projections before and after using one captured Ledger-zone as-of instant; reuse only a request-local memo of authoritative civil-date conversion keyed by actual timestamp and immutable timezone (not cached financial projections), deduplicate affected dates and compute each cycle mapping once; current account balances, income/net expense/principal, deduction composition, atomic/logical/deleted counts, affected months, all account-month actual effects, affected cycles plus current cycle, all active years' Activity counts, Projects and archive/recovery. Use existing `projectLedgerStatistics`, `categorySlicesForTransactions`, `transactionEffectForAccount`, `naturalBudgetCycle`, `projectLedgerBudgetExpense`, `readLedgerActivityYear`. Exact immutable rows independently cover all unaffected historical cycles. Category differences align on stable IDs: `count` statistics-eligible atomic records, `recordCount` all live category-linked atomic records, `amountMinor` authoritative signed category amount. Names and classification amounts are permitted to differ, totals must not. No duplicated calculation.
8. Close the private connection in finally. Re-read the **real** live snapshot before publishing: any intervening write makes the whole preview stale; no rebase/merge/resolution of conflicts. A source DB replacement also invalidates the response. Phase 3 must independently repeat this check inside its own write transaction.

### Isolation and cancellation

`createLedgerService` and `runLedgerWrite` are connection-bound, synchronous, and call only the provided repository/database and clock/ID functions. Real HTTP mutation routes are not invoked. SQLite triggers write only on the private connection, including the revision journal and retention. No live writes or real rollbacks, disk export, external notifications, cache, audit API, new jobs or secrets logging. The existing auth/session boundary is unchanged. Source serialization before and after successful/failing/cancelled previews is byte-identical in isolated WAL tests; injected private trigger failures and hidden-column changes fail closed. Separate WAL writer tests prove real concurrent committed updates are preserved and cause stale rejection.

One admitted expensive preview at a time per server process (HTTP 503 busy for another); no durable plan, queue or cache. HTTP stream uses abort-aware bounded reading. The synchronous core exposes checkpoints after snapshot, between private clone preparation and initial reconciliation, before actual operations, every 32 operations, and before reconciliation/result; async route cooperatively yields and checks the request signal, and generator finally closes/rolls back the private database even on cancellation. Individual synchronous SQLite reads/projections cannot be interrupted mid-call; bounded size makes this a known latency limit. No stored plan survives cancellation.

### Preview contract and errors

`shared/ledgerImport.ts` defines `nuvyn-ledger-import-preview` v1. The returned plan binds source ID/base hash, canonical change set hash, stable plan hash, sorted before/after field-level differences (direct/mapped/derived), record identity and transaction amount/date for identification, versions, explicit topological execution order, mapping IDs and scope counts, no-op IDs, full reconciliation, category differences and affected months/cycles. `asOf` describes actual projection time, not a permission token. SHA-256 domains `nuvyn-ledger-changeset:1\n` and `nuvyn-ledger-import-plan:1\n` bind canonical JSON, not timestamps/random state. Plan hash binds the semantic operations, mapping/no-op detail, execution order and stable category/period differences; the time-sensitive current-cycle/Activity presentation is separately verified at a common as-of. Identical base and proposal, even reordered, produce identical semantic hashes. The plan never includes the simulated SQLite image or unexported table contents.

One request performs one complete planning run and returns the entire v1 plan, with no `offset`, `nextOffset`, `page`, `total` or `pageSize` field specific to pagination. Phase 4 UI must paginate/filter/search locally and may use virtualized rendering. Reusing a displayed plan is not authorization: Phase 3 still re-verifies the whole baseline within its write transaction. Full UTF-8 JSON is bounded at 8 MiB and sent unchanged; no partial result or truncation. Failed prechecks return a single blocking error and no executable partial plan. Success has zero blockers; an empty effective plan has `canContinue:false` and warning `ledger-exchange-no-changes`, without any version increase.

| Machine code | Meaning / next action |
|---|---|
| ledger-validation-failed | malformed JSON/UTF-8/unknown document fields/noncanonical number or existing field validation |
| ledger-exchange-unsupported-version | unsupported protocol; export/generate v1 |
| ledger-exchange-limit | byte/depth/count/DB/preview boundary exceeded (413); no truncation |
| ledger-exchange-source-mismatch / ledger-exchange-baseline-stale | different ledger or intervening change (409); export again and regenerate |
| ledger-not-found / ledger-version-conflict / ledger-transaction-deleted | target missing, wrong version or deleted; fix proposal using fresh data |
| ledger-exchange-field-forbidden / ledger-archived-account / ledger-archived-category | unauthorized proposal field or unavailable archival state |
| ledger-duplicate-category / ledger-exchange-mapping-conflict | final name or execution/mapping conflict |
| ledger-exchange-deduction-invalid | label does not reference a real existing deduction |
| ledger-exchange-invariant | immutable, authorized diff or projection mismatch; no plan returned |
| ledger-exchange-cancelled / ledger-write-busy | request cancelled or another preflight running |
| ledger-internal-error | generic safe 500, no raw SQL/stack or payload logged by the route |

### Phase 3 gate

Review the code and the examples independently before writes. Regenerate/revalidate plans under a live IMMEDIATE write transaction, require explicit user confirmation bound to the baseline and plan fingerprint (not a hash as authority), re-use the exact operation order and existing Service, verify authorized diff and financial invariants **inside the live transaction** before committing. Design idempotent retries and all-or-nothing failure, notifications only after commit, source lineage restore/concurrency and audit policy; decide whether larger-store performance warrants a different isolated subset or worker only after evidence. Keep account/category/transaction IDs, project links, recovery and budget unchanged. Do not auto-apply on upload. Phase 2.1 has zero migrations/dependencies and no apply route, no UI, no AI Agent, no production writes. The prototype retains whole-database isolation; oversized stores fail closed. Measured synchronous checkpoints are still hundreds of milliseconds to about one second at the tested 10k range, so native NAS responsiveness and memory require independent validation before release; a Worker or schema-preserving subset would require a separate design review.
