# Markdown dependency analysis

`analyzeMarkdownDependencies(raw, path, resourceResolver, signal)` in `src/lib/markdownDependencies.ts` runs the Reader's MarkdownIt configuration and resource expansion without rendering HTML. The Reader and analyzer share frontmatter title handling, heading ID allocation, link classification, container parsing, and the Snippet and Include selection rules. Source offsets are recorded only when the production inline rule accepts the reference. Include provenance maps selections back to the originating file and line.

`MarkdownDependency` in `shared/knowledgeIntegrity.ts` distinguishes navigation edges (`wiki`, `link`, `anchor`) from content edges (`image`, `attachment`, `board`, `snippet`, `include`). Every edge includes its source path, line, original expression and target. The analysis also returns the effective heading IDs, structured expansion issues, and source mapping coverage. A bundle implementation can use these content edges with the existing `readMarkdownResource` reader and Board resource contracts. Normal Note links do not enlarge the resource closure. The shared `createWikiTargetResolver` returns the existing reader target plus information about ambiguous basename fallback.

The integrity endpoint uses the Phase 1 Note path policy and reads stable document IDs without importing metadata or changing files. It fingerprints the Note inventory, relevant files, Board scene revisions and asset files. It compares the fingerprints before publishing a result. A scan is not a locked snapshot, and its result is only current as of the check. Any detected conflicting generation makes the report stale.

The endpoint authenticates before scanning and before sending a report. A single scan per Vault streams progress with no cache, can cancel at read and analysis boundaries, and has a two-minute deadline. File reads are sequential. The scanner has an 8 MiB reusable text cache and a 24 MiB dependency retention budget. A note can use up to 2 MiB of source and the same 2 MiB expanded Markdown limit as the reader. The scan caps inventory at 20,000 notes and report output at 10,000 findings or 8 MiB. Incomplete checks are surfaced rather than interpreted as a clean Vault.

## Local performance sample

On a local Node 24 run, 100, 1,000 and 5,000 short synthetic Notes took
approximately 0.08 s, 0.51 s and 2.22 s. Each Note contained a WikiLink,
a local anchor and references to the same Snippet, Include and SVG. Each
Note and each of the three shared resources was opened once. Peak process
RSS at 5,000 Notes was approximately 171 MiB, including runtime startup.
Cancelling at a progress callback stopped the scan before report
publication. These measurements use a local filesystem and small resources.
