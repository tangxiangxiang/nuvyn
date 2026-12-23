# Vault, Diary, and Archive Protocol

## Vault Layout

A vault is a directory of Markdown files. By default it is `src/content/`; production deployments can use `VAULT_DIR`, and Docker mounts the host's `./src/content` at `/app/src/content`.

Nuvyn requires portable, URL-safe logical paths: every folder and file-name segment uses lowercase ASCII letters, digits, and internal hyphens. The `.md` suffix is stored on disk but omitted from Nuvyn paths and URLs. Display titles may use any language because they live in document metadata.

## Protected Roots

The four top-level folders are part of the product protocol:

- `inbox/` for new and unfinished notes.
- `literature/` for source-oriented reading notes.
- `archive/` for settled notes.
- `diary/` for one date-addressed Diary document per local calendar date.

The roots themselves cannot be renamed, deleted, or moved. Missing roots are created by the shared startup seed without overwriting a conflicting file.

## Archive Rules

`archive/` is a recommended organizational area for inactive content, not an immutable or compliance archive:

- The top-level `archive` directory is reserved by Nuvyn so the built-in Archive action has a stable destination.
- `archive/` descendants follow the same file and folder operations available to ordinary Nuvyn content.
- Files can be created, edited, renamed, deleted, and moved within or out of the archive.
- Ordinary folders can also be moved into, within, or out of the Archive. Their name and directory structure are retained.
- Content from any otherwise-legal location can be moved into `archive/`.
- The built-in Archive action remains a convenience workflow and defaults to `archive/<filename>`, with its existing collision suffix handling.

The UI and server protect only the reserved root names. Filesystem confinement, path validation, authentication, lifecycle coordination, history, and recovery guarantees are unchanged.

## Diary Rules

`diary/` is a reserved Calendar-first scope, not a second editor or a general folder tree:

- A managed Diary entry uses the logical path `diary/YYYY-MM-DD` and the physical file `diary/YYYY-MM-DD.md`.
- One valid local calendar date maps to exactly one Diary document. The date command owns creation for Today and past dates; a missing future date is not created.
- Existing future dates can be opened and edited. Managed Diary documents can be deleted through the normal lifecycle, but their identity cannot be renamed or moved.
- Generic file/folder creation under `diary/` is rejected so arbitrary content cannot become a managed Diary identity. Existing unmanaged or invalid files remain visible to FileTree, but Calendar ignores them.
- Diary entries continue to use the ordinary editor, History, Recovery, and save/delete lifecycle. Diary does not change the vault's authentication or filesystem-confinement rules.

## Read Aloud

Open **Settings → AI → Speech services** to add a **MiniMax** or
**OpenAI Compatible** profile. Configure synthesis, transcription, or both.
For compatible services, enter the API root (not an audio endpoint), API key,
and the model and voice supported by that service. Nuvyn connects from the
server, not your browser. HTTPS and HTTP loopback work; in Docker, loopback
points to the container. This version requires an API key.

Save the profile, then reopen it to **Test synthesis** or **Test transcription**.
These tests send a fixed sample, may use API quota, and don't change your
default services or give permission to upload your content.

Select the reading and transcription defaults independently. In Note, read the
whole document or a selection. The first use asks before sending text to the
displayed service; you can withdraw that permission in Settings. Ledger asks
before uploading each recording to the selected transcription service.

The pronunciation dictionary applies to MiniMax. Compatible providers receive
the original text; switching protocols does not delete your dictionary.
Generated MP3s are unencrypted in the user-scoped cache for up to 30 days
after their last use, within a 512 MiB limit. Clear it from **Speech services**
if you no longer need the audio. Instance migration packages omit this cache.

## File Operations

The file tree supports create, rename, move, recursive folder deletion, document properties, link-aware renames, and archive actions. Before a rename or move, Nuvyn can update affected [Note references](links.md) in both directions, including relative references in the moved Notes. Mutations are serialized against editor saves, History actions, and other lifecycle work; a conflicting operation is rejected instead of silently overwriting another writer. If a batch reports that recovery is required, affected editors retain drafts without saving to uncertain paths; unrelated notes may continue to be edited.

Reference updates cover ordinary documents only. An unrelated locked Diary does not block renaming a note or folder. References inside encrypted Diary bodies are not scanned or rewritten; those links may need manual adjustment after a rename. Managed Diary identities remain protected from rename and move.

### Importing Markdown

In Note, right-click a folder and choose **Import…**. On a touch device, hold the folder row to open the same menu. Inbox, Literature, and Archive are valid destinations. Select one or more UTF-8 `.md` files or drop them into the dialog. The folder that opened the menu is the destination.

Nuvyn checks the selection before writing. If an existing file, folder, or another file in the selection uses the same name, **Keep both** shows the new name with a numeric suffix, such as `java-deadlock-1.md`. **Skip conflicts** keeps existing files and skips the conflicting selections. If the destination changes after the check, review the refreshed plan and import again.

The limits are 2 MiB per file, 50 files per batch, and 16 MiB total. Empty Markdown files and uppercase `.MD` extensions are supported. A reverse proxy must allow the selected file bytes plus multipart overhead. Folder uploads and ZIP files are outside this import flow.

Imported notes appear in the existing tree without opening tabs or replacing unsaved edits. The files are normal working tree changes. Review and version them through History if desired. See [Markdown source and properties](editor.md#importing-markdown-source-and-properties) for the rules for text, metadata and links.

You can also select one [Markdown Bundle (.zip)](markdown-bundle.md#import-a-bundle) instead of multiple .md files. It restores one entry Note and its dependencies. Use a [Folder Bundle](markdown-bundle.md#move-a-project-with-folder-bundle) to transfer an entire project. An unchanged restored project can be exported again even when an imported Include was packaged only for selected ranges.

### Moving and selecting items

Drag an ordinary folder onto a destination, use **Move to…** in its context menu, or focus the folder and press **Alt+M**. The destination dialog shows a read-only impact preview before applying the move. Roots and Diary are excluded as sources; Diary, the source, and its descendants are excluded as destinations. Existing destinations are never merged or overwritten.

Use **Ctrl/Cmd-click** to toggle items, **Shift-click** to select a range of visible rows, and **Escape** to leave selection mode. On a touch layout, use **Select multiple** in the file tree or row menu, then tap to toggle items. Selecting a folder covers its descendants even if they are collapsed; the batch does not operate on them twice. From the context menu, move to a destination, archive to `archive/`, or delete the selection. Batch Archive rejects conflicts; the existing single-note shortcut retains its normal suffix behavior.

Batch delete shows the affected paths, document and directory counts, known incoming Note links, and any affected open unsaved documents. Only the selected files and their folder contents are deleted. No unrelated resources are cleaned up, no new Trash is created, and no Git version is created automatically. Browser Recovery drafts are preserved where available; a version that was already committed can be investigated in History.

See [Document Lifecycle Architecture](../architecture/document-lifecycle.md) for the implementation guarantees.

## Note image trash

When deleting a single Note, **Also delete associated attachments** is off by
default. If selected, eligible managed images directly referenced by the saved
Note move to the same Trash after the Note is deleted. Other current references
and uncertain files are kept. This does not delete Board embeds, Diary files,
external images, or arbitrary files. The scan checks saved references, not
unsaved editors or all historical versions. The operation checks at most 100
candidate images in one deletion; additional images remain in the library.

Open Settings → Attachments, select a Note image and run **Check
reference risks**. **Move to trash** is enabled only when the server can prove
the file identity and reliable current scans find no references.
Confirm the risk notice before moving it. Project-local images formally registered by a Folder Bundle import can also be recycled, provided their saved SHA-256 and current file generation match and current references are absent. Recycling retains their original import ownership in the same Trash journal; restoring returns the registration to its original path. For older managed images without an upload record, the server checks that the file still matches the preview before moving it; unregistered project-local images, arbitrary Vault files and Board/Diary resources
are excluded from the **Note image** action. Unreferenced Board images can also
be moved to Trash from Attachments. This keeps the original Asset ID and bytes
readable for saved versions and browser-only recovery checkpoints; it does not
reclaim storage. Restore returns the same image to the active library.

The **Trash** view supports search, paging, preview and **Restore** to the
original path. Restore never overwrites an existing file. If an operation fails,
the binary and pending journal remain available for retry/storage review.
Original authenticated Markdown image URLs still work, including historical
versions and later references. SVG safety checks remain in effect.

Trash does not immediately free disk space; its storage is shown separately.
To free storage, open an individual trashed image, choose **Permanently delete**,
and confirm. Nuvyn blocks deletion when current content (including Boards
in their recycle bin) still references the attachment, or when current
references or resource identity cannot be verified. Git history, staged
changes, reflog, unsynced drafts and Board checkpoints do not block deletion.
An older Markdown version can still be restored, but it may no longer display
deleted attachments. **Empty recycle bin** checks the contents across all pages, independent
of the current search. It processes only the entries from that confirmation,
in batches, keeps protected and unverified items, and reports partial results.
Items added afterwards need a new confirmation. If you close the view or
the operation is interrupted, it does not start any more batches. There is no
automatic expiration. Back up both the Vault
(including `.nuvyn/attachment-trash/`) and SQLite data volume together. After
NAS mount relocation or independent file changes, identity validation may
reject an operation; see the [Phase 4 safety notes](../design/attachment-manager-phase4.md).

Open [Knowledge Integrity](knowledge-integrity.md) from **Settings → Data & maintenance** to check saved Notes, including archived files. The scan is read-only and excludes private Diary bodies and external network checks.
