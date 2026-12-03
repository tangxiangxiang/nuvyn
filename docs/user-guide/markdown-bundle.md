# Markdown Bundle

Right-click a Note in the File Tree and choose **Export… → Markdown Bundle (.zip)**. Markdown (.md) remains the default single-file export. The bundle is a portable copy of one document, not a Vault backup or import format.

Open `README.md` and follow its relative link to the entry document. `vault/` retains source-relative paths, and `boards/` contains static, non-editable SVG previews when needed. Safe local images keep their bytes and format. Snippets keep their complete source; Includes keep their complete Markdown files and directives, but only content dependencies reached by the selected ranges are included. Other Notes are not pulled in through ordinary links or WikiLinks. External image URLs are retained without downloading them. Nuvyn extensions still require a compatible reader.

The root uses the editor buffer if loaded, even if unsaved; otherwise it uses the saved document. Included and Snippet files and Board scenes always use their saved versions. Export does not change any of those sources, drafts, trash entries, active tabs, history, or editor dirty state. ZIP generation runs locally in the browser. No source is sent to an external service.

Necessary relative path edits affect only the copies and keep line ranges intact. A missing, stale, unsupported or unverifiable required dependency stops the export. Cases such as raw HTML with unverified dependencies, an unprovable reference definition borrowed across Includes, or an unsafe Board SVG fail rather than silently losing content. Cancel aborts the active export; if a dependency fails, the dialog remains available for retry.

Version 1 of `manifest.json` contains the entry path, whether the root is from the editor or disk, and the exported paths, types, sizes and SHA-256 of the final bytes. It also records static Board IDs/revisions. The `warnings` array reports detected limitations for this export and can be empty. The README covers general reader compatibility.

Navigation used by the entry and its effective Includes is checked against the extracted `vault/`. A link that cannot retain its original ambiguity is left unresolved, with its original target listed in `unbundledNavigation`. A rewritten unresolved link may display its unbundled path in readers that use the target as its label; explicit WikiLink aliases and heading anchors are retained. External locations in the manifest omit credentials, query strings and fragments. Review the exported text before sharing.

Limits: 2 MiB root/expanded Markdown, 512 KiB per Include, 256 KiB per Snippet, eight levels of Includes, the existing 20 MiB image and 8 MiB static SVG limits, up to 128 distinct source files including the Note, up to 32 Boards, 64 MiB total uncompressed data, 64 MiB + 256 KiB final ZIP, and a 45-second export deadline.
