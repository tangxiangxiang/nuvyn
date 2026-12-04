# Markdown Bundle

Right-click a Note in the File Tree and choose **Export… → Markdown Bundle (.zip)**. Markdown (.md) remains the default single-file export. The bundle is a portable copy of one document, not a Vault backup.

Open `README.md` and follow its relative link to the entry document. `vault/` retains source-relative paths, and `boards/` contains static, non-editable SVG previews when needed. Safe local images keep their bytes and format. Snippets keep their complete source; Includes keep their complete Markdown files and directives, but only content dependencies reached by the selected ranges are included. Other Notes are not pulled in through ordinary links or WikiLinks. External image URLs are retained without downloading them. Nuvyn extensions still require a compatible reader.

The root uses the editor buffer if loaded, even if unsaved; otherwise it uses the saved document. Included and Snippet files and Board scenes always use their saved versions. Export does not change any of those sources, drafts, trash entries, active tabs, history, or editor dirty state. ZIP generation runs locally in the browser. No source is sent to an external service.

Necessary relative path edits affect only the copies and keep line ranges intact. A missing, stale, unsupported or unverifiable required dependency stops the export. Cases such as raw HTML with unverified dependencies, an unprovable reference definition borrowed across Includes, or an unsafe Board SVG fail rather than silently losing content. Cancel aborts the active export; if a dependency fails, the dialog remains available for retry.

Version 1 of `manifest.json` contains the entry path, whether the root is from the editor or disk, and the exported paths, types, sizes and SHA-256 of the final bytes. It also records static Board IDs/revisions. The `warnings` array reports detected limitations for this export and can be empty. The README covers general reader compatibility.

Navigation used by the entry and its effective Includes is checked against the extracted `vault/`. A link that cannot retain its original ambiguity is left unresolved, with its original target listed in `unbundledNavigation`. A rewritten unresolved link may display its unbundled path in readers that use the target as its label; explicit WikiLink aliases and heading anchors are retained. External locations in the manifest omit credentials, query strings and fragments. Review the exported text before sharing.

Limits: 2 MiB root/expanded Markdown, 512 KiB per Include, 256 KiB per Snippet, eight levels of Includes, the existing 20 MiB image and 8 MiB static SVG limits, up to 128 distinct source files including the Note, up to 32 Boards, 64 MiB total uncompressed data, 64 MiB + 256 KiB final ZIP, and a 45-second export deadline.

## Import a Bundle

Right-click an ordinary Note **folder**, choose **Import…**, and select or drop one Nuvyn Markdown Bundle (.zip). Do not mix a bundle with .md files or other ZIPs. Preview shows the entry Note, document and resource counts, destination, and conflicts before anything is written. Keeping both adds a suffix to the imported Note or the entire bundle folder. Skipping an occupied destination skips the whole bundle.

A bundle with only one Note and media puts the Note directly in the selected folder. A bundle with Includes or Snippet sources creates a subfolder named after its entry; cross-directory dependencies are kept under a local dependency folder. Images and static Board SVGs are stored with new Note attachment identities. Snippet sources retain their full bytes, and Include ranges are not expanded into the root document. Newly imported Notes receive new identities. This does not restore editable Boards, full SQLite metadata, drafts, or Git history.

The importer validates the v1 archive, resource limits, paths, SHA-256 digests, static SVG policy, and the effective dependency graph both before and after mapping. A digest confirms that bytes match the manifest, not who made the bundle or whether it is trusted. Do not use this as a full backup, folder migration, or generic unzip tool. Images outside the bundle are not fetched; an unpackaged link is not automatically bound to a same-name Note, and imports with unverifiable references are rejected. References outside effective Include ranges are not guaranteed to be available when an Include is opened by itself.

Limits include a 64 MiB expanded budget, a 64.25 MiB compressed upload budget, 128 business resources, 512 ZIP entries, depth 32, 1 MiB for the manifest and 64 KiB for the README. Root Markdown is at most 2 MiB, an Include at most 512 KiB, a Snippet at most 256 KiB, and images follow Note storage limits. ZIP features not emitted by the v1 exporter, such as encryption, multivolume archives and ZIP64, are not supported. A reverse proxy must allow the bundle plus multipart overhead to reach Nuvyn. A checksum or file signature is not a full raster image decode.
