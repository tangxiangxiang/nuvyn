# Folder Bundle v1

Folder Bundle is a separate project-level format. Single-document Markdown Bundle v1 retains its original entry, manifest fields, editor snapshot, and import behavior.

## Export

The authenticated inventory records saved Notes, eligible project source/image files and an explicit directory list, and excludes technical, credential-shaped and unsupported members. Each project Note becomes a root in the [shared production Markdown dependency analyzer](markdown-dependencies.md#shared-markdown-foundation). The authenticated browser and server resolvers keep their existing access responsibilities. A single path-keyed store shares works across roots; a path with one physical source and several roles is one entry. Original lexical paths inform source ranges and exact destination rewrites. The analyzer checks effective Include expansions separately per root, and the reparse compares expected and actual references by root, owner, source line and mapped target, with anchor, alias and ambiguity on navigation. A shared source span must not acquire contradictory replacements. Ordinary outside navigation is not a content edge. Board scene previews are rendered once per ID and kept static.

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

## Ranged Include re-export

A Folder Bundle v1 Markdown file can be physically inside the project (`scope: project`) but an Include only (`kinds: [include]`, no entry in `documents`). This uses the existing v1 wire shape and its physical scope validation. Older readers can import and render its packaged ranges but do not persist the role for a later re-export. Current readers independently prove that each Include-only file is reachable from an actual root's effective graph. A status, directory name or path from the archive is not treated as local provenance.

SQLite v65 adds a single nullable column to the stable document row. Apply assigns a local import group, relative depth and member/Include role as part of the same atomic transaction that writes document metadata and the receipt. Local role data, source IDs and revision proofs are not exported. Renames and whole-project relocation preserve provenance when the only body changes are parser-proven rebasing of local rooted address prefixes. Changes to other source text or relevant properties trigger full-root validation. History restores use the surviving local stable identity (if any) and recheck the revision; restored or copied content with a fresh identity is a normal Note. An older local import without proof is not assigned provenance by guessing from its folder name. Re-export recomputes coverage from the current source text and Include ranges. Copy, move outside the project, unsupported modifications or lost reachability fall back to strict full-document validation instead of omitting the file. Raw Include content and original selection ranges are preserved even when an unused part lacks a packaged resource.

## Final hardening benchmark

One sample per workload on Debian 13 x86-64, Linux 6.18.64, Node 24.22.3, 9 exposed AMD EPYC 9V74 logical CPUs and about 9,967 MiB reported RAM. Synthetic Vaults and real SQLite WAL; the HTTP section uses a temporary production Nuvyn server bound to loopback. This is not NAS, Docker, browser memory, or long-run latency evidence. Run `node --import tsx scripts/benchmark-folder-bundle.ts <small|medium|large|roundtrip> --http` to reproduce the profile.

| Scenario (Notes / PNGs / extra empty dirs) | ZIP (MiB) | Scan | Analysis | ZIP build | Whole export | Resource reads |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small (5 / 2 / 3) | 0.02 | 22 ms | 36 ms | 9 ms | 91 ms | 2 |
| Medium (100 / 18 / 30) | 4.55 | 108 ms | 125 ms | 62 ms | 471 ms | 18 |
| Large (36 / 84 / 180) | 63.00 | 198 ms | 160 ms | 258 ms | 1,208 ms | 84 |
| Ranged, nested re-export (20 + 1 / 14 / 30) | 1.39 | 54 ms | 94 ms | 27 ms | 268 ms | 16 |

Analysis, scan, compression, resource reads, strict validation and postchecks are separate counters; not all columns add to exactly the whole export. Each large project Note references the same twelve images, and paths are read once across roots. The ranged workload includes two external Markdown sources, a same-named ordinary dependency directory, and a real out-of-range image that is not bundled. After import its additional export took 172 ms.

| Scenario | ZIP-only read | PNG-only pass | In-process archive + graph | Local plan | Transaction-only Apply | Journal writes | Pre-commit temporary tree |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | 2 ms | 1 ms | 11 ms | 10 ms | 66 ms | 44 | 4.52 MiB |
| Medium | 17 ms | 15 ms | 76 ms | 112 ms | 705 ms | 458 | 16.00 MiB |
| Large | 25 ms | 165 ms | 318 ms | 359 ms | 2,039 ms | 914 | 132.88 MiB |
| Ranged | 5 ms | 8 ms | 41 ms | 49 ms | 484 ms | 227 | 9.60 MiB |

ZIP-only and PNG-only passes are separate repetitions, not subdivisions to add to archive + graph. Journal writes count SQL mutations of the import journal, not hardware flushes. Temporary tree size is sampled just before metadata commit and includes both fixtures and the local SQLite/WAL files; it is not a measured disk high-water mark. Transaction Apply starts with an existing Plan and does not include re-upload or re-verification.

| Scenario | HTTP single validation | HTTP folder validation | HTTP Preview | HTTP Apply | Server / harness peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small | 29 ms | 30 ms | 21 ms | 75 ms | 195 / 145 MiB |
| Medium | 50 ms | 145 ms | 248 ms | 964 ms | 239 / 232 MiB |
| Large | 134 ms | 966 ms | 1,986 ms | 2,844 ms | 622 / 851 MiB |
| Ranged | 34 ms | 74 ms | 85 ms | 391 ms | 191 / 174 MiB |

HTTP Apply includes multipart upload, re-planning and publication on loopback; it excludes browser UI interaction and any client delay between Preview and Apply. The single validation probe is one inline PNG of the workload's dimensions, not the full project. Server RSS is the actual production Node process high-water mark; harness RSS also includes fixture construction and transport. The 63 MiB case demonstrates material transient memory use; there is no basis to enlarge the production limits or promise this peak fits a low-memory NAS.

### Historical imports and destructive maintenance

Project imports introduced with SQLite v64 published project-local resources in the Vault, but did not save durable per-resource ownership or a document origin. SQLite v65 added a nullable origin for newly imported Notes, not a backfill. The published import transaction removed the recovery journal. Its idempotency receipt contained the archive digest and result paths, not resource paths and digests, and was temporary. Instance migration clears those receipts. Nuvyn History records Markdown versions, not ownership of their image files.

SQLite v78 records project-local resource paths and hashes in the same transaction as the import. Those records move with the project and survive instance migration; resource ownership does not depend on the continued existence or origin of any referring Note. Legacy reconciliation can use a surviving unambiguous import group and verified live member references, but cannot manufacture provenance when both the origin and per-entry evidence are gone. A working reference, project folder name, byte-for-byte match in another directory, or inclusion in an instance export is not a substitute. A file with no reliable ownership evidence remains available to read and export, but will block destructive reset. A modern registration whose file is missing or whose bytes disagree is separately reported as an integrity error.

For an isolated one-time repair, the original import archive is independent evidence, unlike an export generated from the affected instance. Recompute the import's normalized destinations and bytes, verify the live paths and hashes against that plan and the existing project registrations, and verify live references for missing entries. With verified scope, a pre-repair backup, and exclusive ownership of both stores, insert only the missing rows in one transaction, recheck integrity and reset preflight, and do not write document-origin markers. Preserve the block if the original bundle or project binding cannot be established. This procedure does not add another startup or reset compatibility rule.
