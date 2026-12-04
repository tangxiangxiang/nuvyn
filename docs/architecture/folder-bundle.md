# Folder Bundle v1

Folder Bundle is a separate project-level format. Single-document Markdown Bundle v1 retains its original entry, manifest fields, editor snapshot, and import behavior.

## Export

The authenticated inventory records saved Notes, eligible project source/image files and an explicit directory list, and excludes technical, credential-shaped and unsupported members. Each project Note becomes a root in the existing production dependency analyzer. A single path-keyed store shares works across roots; a path with one physical source and several roles is one entry. Original lexical paths inform source ranges and exact destination rewrites. The analyzer checks effective Include expansions separately per root, and the reparse compares expected and actual references by root, owner, source line and mapped target, with anchor, alias and ambiguity on navigation. A shared source span must not acquire contradictory replacements. Ordinary outside navigation is not a content edge. Board scene previews are rendered once per ID and kept static.

The client packs exact ZIP file and directory entries. The final archive is validated by the same authenticated server-side ZIP, manifest, raster and dependency code used for import. The optimistic verification checks inventory, directory and file identity/timestamps, saved content, portable metadata, link inventory, resource hashes and Board revision before the archive is offered and again before downloading. It does not lock the Vault for the duration or claim filesystem/SQLite atomicity.

Illustrative manifest (hashes and sizes elided for readability):

```json
{
  "format": "nuvyn-folder-bundle",
  "formatVersion": 1,
  "exportedAt": "2026-12-04T00:00:00.000Z",
  "sourceFolder": "literature/concurrency",
  "folderName": "concurrency",
  "root": "vault/literature/concurrency",
  "directories": ["vault/literature/concurrency", "vault/literature/concurrency/empty"],
  "documents": [{"path": "vault/literature/concurrency/overview.md", "metadata": {"title": "Concurrency", "summary": "", "tags": []}}],
  "resources": [{"sourcePath": "literature/concurrency/overview.md", "bundlePath": "vault/literature/concurrency/overview.md", "scope": "project", "kinds": ["document"], "bytes": 0, "sha256": "<sha256>"}],
  "externalResources": [],
  "unbundledNavigation": [],
  "excludedFiles": [],
  "warnings": []
}
```

## Import and recovery

The ZIP parser validates paths, folded collisions, sizes, checksums and directory records before mapping. Trusted scope comes from cross-checking ZIP paths against the declared root, never a manifest claim about existing target files. A new project root is always allocated, including for no-document archives. Keep-both and Skip act on that root. Shared paths are normalized deterministically and rejected on a normalization collision. An external dependency `reference/example.java` imported into `inbox/concurrency-1` maps to `inbox/concurrency-1/bundle-dependencies/reference/example.java`, with a safe alternative dependency-directory name if needed. Board images use the managed image path; ordinary project images keep their project-relative identity.

The existing SQLite v64 import coordinator handles the entire plan with explicit owned-directory records, per-file staging, create-only publication, and a single metadata/receipt transaction. The journal hides unfinished project directories, including empty ones, and files from Note lookups. Only durably proven owned files or directories are eligible for rollback. If identity cannot be proven after a crash, recovery keeps the incumbent and fails closed where applicable. Metadata assigns new document IDs. Portable SQLite fields win for the explicitly supported properties without injecting fields into frontmatter.

Project references share a bounded budget: at most 128 business files, 512 ZIP entries, 64 MiB expanded (including manifest and README), 64 MiB + 256 KiB final archive, 32 path segments, 16,384 effective content/navigation/other portable references, existing per-kind limits, and the strict raster validation budgets. JPEG, WebP and AVIF are structure-checked, not fully decoded by the server. Folder export does not include all arbitrary filesystem content. The signed preview is not persisted until import, and retrying the same confirmed plan reads the session-bound receipt rather than creating another project.
