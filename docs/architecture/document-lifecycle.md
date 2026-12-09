# Document Lifecycle

Document creation, rename, move, and deletion are server-owned transactions. They coordinate the filesystem, stable document identity, SQLite metadata, open editor state, recovery drafts, link references, and history operations.

## Stable identity

A document's path can change while its metadata and draft identity remain associated with it. Nuvyn assigns a stable document ID and stores the current path in SQLite. Lifecycle operations update this mapping as part of the mutation.

## Mutation flow

1. Validate the requested path and reserved-root contract.
2. Acquire the relevant document or folder coordination barrier.
3. Flush or block conflicting saves where the operation requires it.
4. Prepare durable filesystem and metadata work.
5. Commit the mutation and any reference rewrites.
6. Update client state using the server result.

Folder rename transactions use a durable journal because one folder can contain many documents and metadata identities. Recovery validates that a journal still owns the paths it describes before replaying or rolling it back.

## Reference updates

Rename and move operations can rewrite supported Wiki and Markdown links that point to the moved document. Reference rewriting is journaled so a process interruption does not leave it half-applied without a recovery record.

## Archive workflow

The shared archive protocol is enforced on both client and server:

- `inbox`, `literature`, and `archive` are reserved top-level roots;
- the roots themselves cannot be renamed, deleted, or re-parented;
- `archive/` is a recommended organizational area, not a permission boundary;
- descendants of `archive/` use the same file and folder lifecycle rules as ordinary Nuvyn content;
- files and ordinary folders can move between legal Note parents; a folder reparent keeps its basename and requires an explicit, revalidated plan;
- the built-in Archive action defaults to `archive/<filename>` and retains collision handling.

The server remains authoritative even if a client bypasses the interface. Filesystem confinement, authentication, history, recovery, and lifecycle safety remain independent of archive membership.

## Diary workflow

`diary/` is a reserved root with a date identity contract:

- the root itself cannot be renamed, deleted, or re-parented;
- managed documents use the exact logical path `diary/YYYY-MM-DD` and physical path `diary/YYYY-MM-DD.md`;
- Today and past missing dates use the server-owned date command; missing future dates are not created;
- managed entries reuse the ordinary editor, save, History, Recovery, and delete lifecycle, while identity-changing rename/move operations and generic creation under `diary/` are rejected;
- unmanaged or invalid content already present under `diary/` remains ordinary FileTree-visible content and is excluded from the Calendar projection.

The date identity and future-date rules are server-authoritative. They do not alter authentication, path confinement, atomic writes, or the ordinary lifecycle used by other vault documents.

## Failure behavior

### Note batch coordination

Markdown import uses a separate create-only plan described below. The existing batch lifecycle covers structural mutations of saved notes.

A batch normalizes parent/child selection, validates every destination before writing, and fingerprints the physical source inventory and the reference plan. Ordinary Note sources and targets exclude the reserved Diary namespace. Batch archive is a predetermined move, with no automatic suffix. The coordinator holds the Vault mutation and structure barriers, revalidates source ownership inside the existing lifecycle steps, and records progress in SQLite schema v63. Reference writeback uses the final mapping for the whole batch and the ordinary expected-body save contract. File and folder renames and batch moves use direct Reader grammar analysis and check shared definition ranges, target identity, and the final parsed result. A relevant unverifiable rewrite blocks the operation when reference updates were requested.

The batch journal is a roll-forward checkpoint, not an atomic filesystem snapshot or a recycle bin. Once an individual step finishes, it is not implicitly undone if a later item fails. Startup first resolves existing per-item journals, then checks and resumes the batch. An ownership conflict or changed reference blocks completion without overwriting another writer. The API reports the batch as incomplete rather than returning success. It returns the affected source, destination and reference Note paths; the editor preserves draft bytes and stops automatic and manual saves to those paths in that session without remapping tabs on a guess. Ordinary server Note saves and creates on affected paths remain guarded while the journal exists, even if the page reloads. A cross-parent V4 folder journal stays beside its original source, including when it describes a reverse move.

Lifecycle code fails closed when ownership, source identity, or the current disk state is ambiguous. Startup recovery runs before the server begins accepting normal requests. See [Crash Recovery](crash-recovery.md).

The [Markdown dependency analyzer](markdown-dependencies.md) reuses the Note path and stable identity rules for read-only integrity checks. It does not run within the lifecycle write barrier.

## Markdown import

`server/noteImportPlan.ts` takes bounded, decoded input from `NoteImportInput` and produces the same folder, metadata, name allocation, warnings, and exact source changes for Preview and Apply. The public DTOs are in `shared/noteImportProtocol.ts`. Preview does not mutate the Vault or database. Its five-minute, session-scoped token signs the proposal, source hashes, destination directory generation, and relevant incumbent paths. Apply recomputes the plan and rejects a changed revision. The body is uploaded again on Apply, so plaintext is not retained in a preview store.

`executeNoteImport` takes the verified plan under the Vault mutation and structure locks, then takes the target document locks. It reserves one SQLite recovery record for the batch and stages each file on the destination filesystem. The manifest separates ownership, content integrity, and publication:

| Checkpoint | Evidence and recovery behavior |
| --- | --- |
| **Planned** | The destination, intended byte count and SHA-256, and the generated staging name are recorded. There is no ownership proof. A regular file already at that technical name is kept; the name alone never authorizes deletion. |
| **Staging** | Exclusive creation is proven by the writer handle's device, inode and birth time, bound to the original directory and ancestors. There may be no bytes, partial bytes, or complete bytes awaiting a checkpoint. Exact-content files can be removed. Incomplete files are retained in place only when they are still the verified, single-link, unpublished staging generation. |
| **Prepared** | File write, file sync and close have succeeded. Exact byte size and SHA-256, file generation, and directory ancestry are verified, and the parent directory is synced where supported before persisting this checkpoint. |
| **Published** | The existing create-only hard link creates the Note without overwriting an incumbent. The parent directory is synced before the next checkpoint where supported. Recovery checks what actually landed on disk, including both names after the link but before the published checkpoint. |

Only pre-publication stages use the isolation rule. Rollback of prepared/published files still requires exact content and ownership; external target files are not overwritten or removed. The non-Markdown, extensionless `.nuvyn-import-<id>-<part>` names kept for review stay outside the Note tree, metadata scan, search, and link candidates. No hidden file is promoted to a Note by recovery. One SQLite transaction initializes fresh document identities and their properties, records the result receipt, and removes the recovery record. The receipt is scoped to the session and retained for up to 24 hours for retry. Neither journal nor receipt stores Markdown bodies. After commit, one link-index update installs the batch, and the client refreshes the tree without changing the current editor.

Markdown Bundle Import can reuse the validated input shape, name allocation, durable ownership/phase checkpoints, exact byte verification, and create-only publication boundary. ZIP and Manifest checks, a bundle-specific source map, binary attachments, and strict content dependency validation require a separate preflight and are outside the Markdown file input contract.

### Bundle import

Bundle Preview/Apply shares the Note import lock, receipt table, and durable journal. Preview is read-only. Apply re-plans from the uploaded archive and its session-bound preview nonce; it compares the revision before staging. The v3 journal records nested directory identities and exact staged bytes for documents, Snippets, and images. Each new directory has a persisted creation intent, then exclusive `mkdir`, then a persisted ownership identity, then parent-directory sync before the transaction may place children or staged files inside it. On recovery a path is never inferred to be owned from its name, emptiness, or creation intent. The `mkdir`/ownership-checkpoint window can leave an ordinary directory behind; its contents are not removed or adopted. Files are created exclusively, published by create-only links, and checked before the SQLite transaction records Note identity, image provenance, the receipt, and journal removal. The recovery journal remains v3. SQLite v65 stores only locally assigned Folder Bundle document provenance; no manifest-supplied identity is retained. No individual upload, Board, or document-creation endpoint is invoked as a substitute for the transaction.

Folder Bundle reserves empty and resource-only project directories as soon as the journal records its intent. Normal Note and folder writes, relocations, batches, attachment mutations, and History restore respect the applicable reservation at the mutation boundary. Creating a sibling such as `inbox/project-other` does not conflict with `inbox/project`. Imports still share one durable journal slot, and a new Apply waits for any retained record to be resolved. Reads and scans exclude unfinished import artifacts or reject a scoped request to a protected object. See [journal ownership](crash-recovery.md#note-import-journal-ownership) and [pending Folder Bundle paths](crash-recovery.md#pending-folder-bundle-paths) for read, write, and recovery boundaries.


## Note 文件树可见性

隐藏是实例内的组织偏好，不是权限或加密。普通文档和目录（包括任何名为 `assets` 的目录）默认显示。三个 Note 系统根始终可见，其直属隐藏项可经根目录右键菜单临时显示。临时显示仅作用于该父目录，在折叠该目录或祖先、切换 Workspace、刷新时清除；不影响搜索或补全。

SQLite v66 使用独立的可见性表。文档以既有稳定文档 ID 标记；已有身份的 Git 还原与内部回滚保持标记，新身份不继承路径上的标记。文件夹以既有文件系统 generation（设备号、inode、创建时间）标记，同卷原子重命名不改变它；重放式移动在确认源、目标 generation 后复制标记，覆盖其具有独立标记的子目录。Git 不存储目录身份，删除后由 Git 重新创建的目录是新目录。底层文件系统没有稳定目录 generation 时，拒绝修改对应目录的隐藏属性而不是按路径猜测。

`/api/tree` 返回完整结构和节点自己的隐藏标记；浏览器仅对展示投影做筛选。`/api/posts` 在完整摘要上为主动发现标记有效隐藏，正文索引、标签浏览及 WikiLink 候选只纳入可发现条目。已存在的链接仍使用完整索引。历史记录、直接读取、打开的编辑草稿、移动/删除影响预览、Bundle 导出、知识完整性和附件管理不因隐藏改变范围；Bundle 不携带隐藏属性。
