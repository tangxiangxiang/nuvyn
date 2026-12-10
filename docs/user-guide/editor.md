# Editor and Draft Recovery

## Editing

Nuvyn uses Monaco for Markdown source editing and a separate Read mode for rendered output. There is no split Preview mode. Use the navigation-bar toggle to switch modes.

Open **Markdown Guide** from the Note Activity Bar to search the supported
syntax and see safe live previews. Each source example has an independent copy
action that copies only its original Markdown. The guide is available even when
no Note is open and does not change the editor or reading position. Examples
that require personal Vault files or a Board are source-only, and links remain
inside the guide rather than navigating to personal content.

### Edit a Markdown table visually

In Note edit mode, right-click inside an ordinary Markdown table and choose
**Edit Table Visually**. Double-click a cell or press Enter to start editing.
Plain text edits in place. Enter confirms a cell, Escape cancels it, and
Tab or Shift+Tab confirms and moves to the next or previous cell. Standalone
badges and links open a small editor next to the cell; complex content can
be edited there as Markdown. Right-click a cell to edit its format, or use
the cell menu or **Rows and Columns** to change the table structure.

**Source** previews and copies the draft without changing the Note. Confirm
applies only the selected table as one undoable Monaco edit; Cancel leaves
the Note unchanged. If the document changed while the dialog was open,
copy the draft and reopen the current table to avoid overwriting new content.

Phase 1 supports rectangular top-level tables. Use the source editor for
nested, irregular, or oversized tables. Use `\|` for literal pipes, including
WikiLink aliases and pipes inside code spans. Preview links do not navigate,
and images are not fetched or displayed in the dialog; image source is preserved.

### Images in Notes

Use the existing **Insert image** control, drag a local image into the editor, or paste a local image file when the clipboard provides one. Nuvyn uploads it to the Vault and inserts a Markdown image reference; PNG, JPEG, WebP, GIF and AVIF keep their existing behavior.

Static SVG files are supported up to 8 MiB. SVG is validated on the server before storage and again when read, so scripts, event handlers, remote resources, animation, arbitrary HTML, and unsupported CSS are rejected. Common static vectors, text, internal gradients/clipping, and bounded Excalidraw WOFF2 fonts and raster embeds are supported. Excalidraw exports containing unsupported features such as SVG filters may be rejected; the file is not silently converted to PNG. Raw inline `<svg>` markup is still not allowed in Markdown.

## Importing Markdown source and properties

Use [Import… from a Note folder](vault.md#importing-markdown) to bring UTF-8 Markdown into the editor. Import keeps BOM, line endings, Markdown formatting and the original Frontmatter in the file. When needed, the file name is converted to a lowercase path slug. A name with no usable ASCII slug gets a stable hashed fallback. The display title comes from valid Frontmatter, a level-one heading, or the original file name. Supported title, summary, tags, and legacy timestamps initialize SQLite metadata. External IDs and other unknown fields never set internal identity or permissions. Invalid YAML can remain as text; executable Frontmatter and unbounded aliases are rejected.

Same-batch sibling links can follow a uniquely matched Markdown file when import changes its name. This covers relative Markdown links, WikiLinks, and shared Markdown link definitions. Anchors and aliases are preserved. Links with missing or ambiguous targets, references to skipped files, paths that need the original folder layout, and resource references stay as written. Existing Vault names may still resolve such references differently; use [Knowledge Integrity](knowledge-integrity.md) for review. Import does not fetch remote URLs, recreate attachments, or load Snippet and Include content during preflight or execution.

## Document Export

### Export from File Tree

Right-click an ordinary Note in the File Tree and choose **导出…** / **Export…**. Select **Markdown (.md)**, **Markdown Bundle (.zip)**, **HTML (.html)** or **PDF (.pdf)**, then choose **Export**. Markdown remains the default. Folders do not have this action. Press Escape or Cancel to close the format chooser; focus returns to the selected tree item.

Document export is available only from the File Tree context menu. It does not add controls to the reading or editing surface. Managed Diary documents retain their existing **Export PDF** action and do not offer Markdown, Markdown Bundle or HTML export; Diary access must remain unlocked during the export.

### Markdown: original source

Markdown downloads a single UTF-8 `.md` file. It preserves the source text, including Frontmatter, original line endings, Flex, Callouts, Mermaid/MarkMap fences, math, WikiLinks, Include/Snippet directives, image references and Board references. Export does not render, expand or reformat these constructs.

The filename comes from the original file basename, not the document's display title. An existing `.md` extension is not duplicated. Unsafe filename characters are replaced, reserved device names are prefixed, and very long names are limited to 200 UTF-8 bytes before the extension without splitting Unicode characters.

**Images, attachments, Include targets, Board scenes and other referenced files are not bundled in Markdown.** This is not a Vault backup. Nuvyn-specific syntax may require Nuvyn or a compatible renderer.

### Markdown Bundle: editable source and dependencies

Choose [Markdown Bundle](markdown-bundle.md) for a ZIP containing one Note and its effective local content dependencies. It keeps editable source and includes safe static Board previews, without recursively collecting ordinary Note links.

### HTML: standalone offline reading

HTML downloads one `.html` file, named after the original Note basename using the same filename safety rules as Markdown. Open the downloaded file directly in a browser; no Nuvyn session, server or CDN is required. The document always uses a responsive Light Theme, not PDF's A4 pagination.

It preserves rendered headings and Frontmatter title handling, Flex, callouts/containers, syntax highlighting and line numbers, tables, footnotes and KaTeX. Code-group panels and Details are expanded in the exported copy. Include/Snippet content is expanded through the existing authenticated resolver. Mermaid/MarkMap become static SVG; Board references become static previews, not editable scenes.

Supported authenticated local images, base64 image data URLs and KaTeX WOFF2 fonts are embedded. Image bytes are not resampled. SVG uses the same strict static validation policy as Note uploads. Repeated local image resources are read once per export. Internal Wiki/Vault links become readable non-navigation text; valid document anchors remain usable. Ordinary public HTTP(S) links may still be opened by the reader.

Export fails if an essential image, Include/Snippet, formula, diagram or Board cannot be packaged safely. Remote images are not fetched for HTML packaging. Image-bearing MarkMap labels and Mermaid source containing external/resource URLs are currently rejected before widget mounting; use ordinary local Markdown images alongside the diagram. The result contains no executable scripts, interactive diagram toolbars or Nuvyn API resource links, and carries a restrictive offline CSP.

Limits: 20 MiB per raster image, the existing 8 MiB static SVG limit, 128 distinct packaged resources including fonts, 32 diagram/Board widgets, 100,000 initial rendered elements, 64 MiB aggregate resource bytes and 64 MiB final UTF-8 HTML. Resource/widget waits are bounded to 15 seconds; the whole HTML transaction is bounded to 45 seconds. Large or incomplete documents fail without silently removing content. The existing Markdown Include size/depth limits also apply.

Leaving the workspace, losing authentication or disposing the export cancels pending work. No draft is saved or editor model rebuilt by export. Retry remains available in the existing format chooser after a resource failure.

### PDF: rendered document

Nuvyn renders the current Markdown document and downloads an A4 portrait PDF directly. The result is a semantic, print-optimized equivalent of Read Mode rather than a pixel-identical copy of the app. It includes, when present:

- headings, paragraphs, lists and task lists;
- quotes, callouts, links and footnotes;
- code blocks and tables;
- Chinese, Japanese, English and Emoji;
- rendered KaTeX formulas;
- rendered/static Mermaid and MarkMap diagrams;
- local and normally loadable images.

KaTeX, Mermaid and MarkMap are exported as their rendered/static result. Reader-only diagram controls such as pan and zoom are not included.

### Unsaved and closed documents

For all four formats, if the selected document is open and loaded successfully, export uses that document's current live editing buffer, including unsaved edits. You do not need to save first. Export does not force a save, change the dirty state, or create a Git commit. Each export captures one immutable source snapshot; later edits do not change an export already in progress.

If the document is not open, File Tree export reads the authoritative document in the background. It does not open a visible tab or change the current workspace.

### PDF format and filename

The download is a `.pdf` file with an A4 portrait, light, print-friendly layout. The filename is selected from these sources, in order:

1. frontmatter `title`;
2. the first Markdown H1;
3. the document title;
4. the filename without `.md`;
5. `nuvyn-document`.

The selected title is sanitized for a filesystem filename while preserving Unicode.

Even when Nuvyn is in Dark Mode, the exported document uses a printable Light Theme. Images are allowed to settle before capture; remote images remain subject to browser CORS rules, so CORS-compatible images are best effort and incompatible remote images are not used to weaken browser security.

The PDF uses A4 portrait pagination. Code and tables adapt to the printable width, and content that is taller than one page may continue onto later pages.

### Export status and failure recovery

Only one document export can run at a time. While exporting, duplicate submission is disabled. No additional export is queued.

If an export fails, Nuvyn ends the transaction and removes any temporary export surface. The format chooser remains available for retry. The document and workspace remain unchanged. The existing Diary PDF action retains its existing error handling.

Each open document has its own workspace tab and unsaved buffer. Useful shortcuts include:

| Action | Shortcut |
| --- | --- |
| Save now | `Ctrl+S` / `Command+S` |
| Close active tab | `Ctrl+W` / `Command+W` |
| Open command palette | `Ctrl+P` / `Command+P` |
| Toggle Files panel | `Ctrl+B` / `Command+B` |

## Zen Mode

On an open Note or unlocked Diary document, use `Ctrl/Cmd+K` followed by `Z` to toggle Zen Mode. You can also enter it without a visible control: hover over the Nuvyn Logo for three seconds with a mouse, or long-press the Logo for three seconds on a phone or tablet. After the Logo constellation finishes, the surrounding workspace fades away. A normal tap or click on the Logo still opens the home page.

Press `Escape` or use the keyboard shortcut again to leave Zen Mode. The editor, reading mode, unsaved drafts, and Diary session remain the same; refreshing the page returns to the regular workspace layout.

Ledger supports a simpler focus mode from the same Logo gesture: it hides only the global navbar, leaving accounts and transactions unchanged. Use the small **Exit focus mode** button (also available on touch screens), press `Escape`, or toggle `Ctrl/Cmd+K` followed by `Z` to return to normal. Refreshing also resets Zen. Moving to another Ledger page or Workspace also exits this temporary mode.

Edits are marked dirty immediately and are saved after 800 ms without another keystroke. If more typing occurs while a request is in flight, Nuvyn acknowledges that revision and then saves the newer one.

## External Changes and Conflicts

Every save sends both the intended content and the last content read from disk. If another application changed the file, the server returns the current disk version instead of overwriting it. The editor enters an external-change state so you can choose which content to keep.

Closing, renaming, moving, deleting, restoring, or versioning a document first establishes a mutation barrier. Pending saves are settled or paused before the lifecycle operation proceeds.

## Browser Draft Recovery

Unsaved buffers are also persisted to IndexedDB under the database `nuvyn-draft-recovery`. Draft identity combines the current vault and the stable document ID, so a rename can move the draft with the document instead of treating it as a new note.

After a reload or crash, Recovery compares the draft with the current disk state:

- If the disk still matches the draft's saved baseline, the draft can be restored into the editor.
- If the disk changed, Recovery preserves both versions for review.
- If the document moved or was deleted, Nuvyn uses stable identity and conflict records rather than guessing a path.

Draft recovery is browser-local. It is not stored in SQLite, Git, or the Docker data volume. A different browser or cleared site data cannot recover it. Individual drafts are limited to 2 MiB; cleanup limits a vault to 100 recovery records or 20 MiB of recovery content.

For server-side interruption recovery, see [Crash Recovery Architecture](../architecture/crash-recovery.md).

To restore a [Markdown Bundle](markdown-bundle.md#import-a-bundle), use the destination folder's **Import…** action in the File Tree. A Board preview in the bundle becomes a static Note image, not an editable Board.
