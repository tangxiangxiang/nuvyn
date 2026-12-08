# Markdown dependency analysis

`analyzeMarkdownDependencies(raw, path, resourceResolver, signal)` in `shared/markdown/markdownDependencies.ts` runs the Reader's MarkdownIt configuration and resource expansion without rendering HTML. The Reader and analyzer share frontmatter title handling, heading ID allocation, link classification, container parsing, and the Snippet and Include selection rules. Source offsets are recorded only when the production inline rule accepts the reference. Include provenance maps selections back to the originating file and line.

`MarkdownDependency` in `shared/knowledgeIntegrity.ts` distinguishes navigation edges (`wiki`, `link`, `anchor`) from content edges (`image`, `attachment`, `board`, `snippet`, `include`). Every edge includes its source path, line, original expression and target. The analysis also returns the effective heading IDs, structured expansion issues, and source mapping coverage. A bundle implementation can use these content edges with the existing `readMarkdownResource` reader and Board resource contracts. Normal Note links do not enlarge the resource closure. The shared `createWikiTargetResolver` returns the existing reader target plus information about ambiguous basename fallback.

`analyzeDirectMarkdownReferences(raw, path)` uses the same rule outcomes and link classifier with no resource reads or Include expansion. It returns authoring locations and, where provable, the original path range with an expected UTF-16 substring. MarkdownIt's accepted definition owns a reference-style link or image; the first effective definition can serve several occurrences while later duplicates stay untouched. Snippet and Include use the same physical-line ownership checks as expansion. Direct analysis never rewrites a flattened Include result.

The Note file-tree lifecycle looks up candidate targets before and after the requested path mapping. It applies non-overlapping, exact-source edits backwards, then re-parses the proposed source and checks the resulting paths before any write. A move must not silently assign a target to an unresolved link or replace an ambiguous target with a different identity. A protected document or markup outside the supported grammar stays outside rewrite scope. The older relationship index remains an advisory display; mutating previews no longer depend on that index for proof. The internal AI rename tool's legacy backlink maintenance is not covered by this file-tree contract.

The integrity endpoint uses the Phase 1 Note path policy and reads stable document IDs without importing metadata or changing files. It fingerprints the Note inventory, relevant files, Board scene revisions and asset files. It compares the fingerprints before publishing a result. A scan is not a locked snapshot, and its result is only current as of the check. Any detected conflicting generation makes the report stale.

The endpoint authenticates before scanning and before sending a report. A single scan per Vault streams progress with no cache, can cancel at read and analysis boundaries, and has a two-minute deadline. File reads are sequential. The scanner has an 8 MiB reusable text cache and a 24 MiB dependency retention budget. A note can use up to 2 MiB of source and the same 2 MiB expanded Markdown limit as the reader. The scan caps inventory at 20,000 notes and report output at 10,000 findings or 8 MiB. Incomplete checks are surfaced rather than interpreted as a clean Vault.

## Shared Markdown foundation

- **Shared core:** `shared/markdown/` owns the single Markdown-it parser assembly and plugin order, token and string HTML contracts, inline source ownership (UTF-16 offsets), frontmatter, headings, Board references, resources and dependency analysis. The Emoji generator produces one artifact under `shared/markdown/generated/`. A logical image URL is only a deterministic string; constructing it does not read or authorize a resource. The common filename slug helper remains in `shared/slug.ts`.
- **Browser adapter:** `src/lib/markdown.ts` retains rendering integration, and `src/lib/authenticatedMarkdownResourceResolver.ts` performs authenticated requests. Shiki, KaTeX DOM mounting, interactive widgets/navigation, DOM sanitization, editor state and browser export operations remain frontend concerns.
- **Server adapter:** `server/markdownResources.ts` supplies authorized file reads and stronger canonical-path validation. The server continues to own Vault and Diary access, ownership/fences, persistence and Bundle resource validation. Shared reference semantics neither grant access nor weaken these boundaries.

Reader, Bundle analysis, Knowledge Integrity and Note reference maintenance use the same grammar. Production runs from `dist/`, `server/`, `shared/` and the pruned dependencies, without a frontend source allowlist.

## Interactive widget mounts (browser only)

`RenderedMarkdown` registers the Markmap and Mermaid adapters separately.
`useMarkdownWidgetMountLifecycle` owns the observer, app registry, root
containment check and teardown for one adapter call. It synchronously scans at
attachment, then removes orphaned apps before scanning new placeholders on
mutation. Each article and widget type owns its own observer and apps.
Mermaid alone retains its cancellable 60 ms trailing timer; Markmap scans
immediately. Neither the offline export surfaces nor live articles share
mutable state with one another.

The adapters still own the selectors, host classes and component props.
Mermaid refuses resource-bearing source **before** app creation for offline
export, leaving the existing failure marker; Markmap passes `offlineExport`
to its component, which applies its existing resource rules. This DOM helper
is frontend-only and does not participate in parsing, resource authorization,
or Bundle validation.

## Local performance sample

On a local Node 24 run, 100, 1,000 and 5,000 short synthetic Notes took
approximately 0.08 s, 0.51 s and 2.22 s. Each Note contained a WikiLink,
a local anchor and references to the same Snippet, Include and SVG. Each
Note and each of the three shared resources was opened once. Peak process
RSS at 5,000 Notes was approximately 171 MiB, including runtime startup.
Cancelling at a progress callback stopped the scan before report
publication. These measurements use a local filesystem and small resources.


A Phase 2B comparison on Node 24/Linux used the same generated notes (shared
reference definition, WikiLink, anchor, Snippet, Include, and SVG) on the same
local workspace. Expanded scan times for 100 / 1,000 / 5,000 notes were about
0.18 / 1.03 / 5.09 s on the baseline and 0.36 / 1.02 / 4.81 s on the
candidate. The candidate's one-pass move plan with one target referenced by
every note took about 0.12 / 0.83 / 3.04 s; the execution recheck may scan
again. Peak process RSS was about 179 MiB baseline and 175 MiB candidate
(including the candidate move plan). These are single local measurements,
not production or NAS estimates.


## Markdown Bundle

The client requests the shared expanded analysis in portable mode to capture
effective content dependencies, provenance, and external/inline references.
Direct analysis maps existing destinations and winning shared definitions to
validated UTF-16 spans, including full destinations for Board and authenticated
resource URL replacement. The exporter changes only confirmed spans in copies,
then analyzes the virtual extracted Vault with the same Reader parser and
requires the resulting content graph to match by source, line, kind and target.
Unprovable mappings and unsupported raw HTML fail closed.

The shared Note resolver also compares navigation before and after extraction
using mapped ZIP identities and preserving heading anchors and explicit WikiLink
aliases. Navigation that would silently lose its ambiguity or bind to a different
Note is kept unresolved when its original resolution cannot be preserved. The
manifest records the original unbundled targets and emits only warnings supported
by the effective export. The README uses an encoded relative Markdown link to
the entry and carries general reader compatibility information.

Authenticated resource reads reuse the existing safe-path and Attachment Trash
resolver. Bundle mode retains exact BOM/line endings and safe image bytes and
returns a SHA-256 fingerprint. A second bounded GET compares the fingerprint
without retransmitting content. Board assets use the saved static preview path
with a reduced read budget, and the scene revision is rechecked. These are
optimistic snapshot checks, not a global write lock. Analysis, hashing and ZIP
assembly run in the browser, including when the private NAS uses plain HTTP.
`fflate` is promoted from the existing MIT dependency for ZIP streaming; the
MIT SHA-256 fallback keeps non-secure-context hashing local. Raster images
already compressed are stored; text and SVG are deflated in bounded slices.

See the [Markdown Bundle user guide](../user-guide/markdown-bundle.md).

### Markdown Bundle import

Bundle import verifies the effective dependency closure using the production parser and an in-memory resolver. It plans the final paths without reading resource bytes from the destination, edits the parser-owned source ranges, and compares the reparsed dependency and navigation sets against the plan. Navigation to an unpackaged target stays unresolved if a destination Note would otherwise match by name. The production WikiLink resolver exposes candidate identities and priority without changing ordinary Reader resolution. The importer preserves bundled ambiguity only when the mapped ordered candidates match in the canonical bundle, warm appended index, and cold natural-order index. A candidate added by the destination, an order change, or unprovable priority downgrades the link to an explicit, verified unbound address under `@/nuvyn-unbundled/`. The parser supplies trusted source ranges, including shared reference definitions and aliases; the importer verifies anchors, aliases, targets, and ambiguity again after rewriting. If a required rewrite cannot be safely shared or would modify exact Snippet bytes, the import is rejected rather than guessed. Normal reading of a separately opened Include outside the exported selection is outside this guarantee.

Bundle work is bounded and sequential: stored ZIP entries use views rather than copies and each deflated entry or raster stream is validated under resource limits. Resource SHA-256 is checked before interpreting a file. Imported PNG/GIF receive bounded compressed-stream checks, and JPEG/WebP/AVIF receive bounded structural validation. The server does not promise browser-equivalent decoding for all formats. Raster validation does not transcode files; static SVG still follows the existing sanitization policy.


### Shared export gate and Folder Bundle roles

Both browser Bundle exporters now send their completed ZIP to the same authenticated, origin-checked Nuvyn instance for the existing portable archive and dependency validation. The route does not publish or retain the ZIP or create a receipt. The browser then rechecks source fingerprints before downloading. This includes editor-only single-Note snapshots without saving them. Target-dependent names, conflicts, free space and filesystem publication remain Apply concerns.

Folder Bundle v1 distinguishes physical project membership (`scope`) from Markdown analysis roles (`documents` and `kinds`). An imported Include can remain physically inside the project without becoming a root. A dependency-only Markdown entry must be reached by current, strictly validated effective Include ranges; a manifest label alone cannot waive validation or hide an orphan. See [Folder Bundle architecture and measurements](folder-bundle.md).
