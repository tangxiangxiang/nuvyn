# Links and Backlinks

Nuvyn recognizes Wiki links and vault-relative Markdown links between notes. The right rail shows two views for the active document:

- **Backlinks** lists notes that link to the current note.
- **Outgoing links** lists notes referenced by the current note.

The server builds an in-memory forward index from Markdown files and derives backlinks from it. Duplicate references to the same target and anchor in one source are collapsed for display. External URLs, root-absolute URLs, and links inside code are not treated as vault relationships.

Broken Wiki links remain visible in rendered Markdown as missing targets, but only resolvable targets appear in the relationship index.

When a rename may affect inbound references, Nuvyn can show the impacted source paths and update them as part of the guarded lifecycle operation. If a referenced document changes during planning, the rename fails with a retryable conflict rather than writing a stale reference update.

File, folder and selection moves can maintain references in both directions: notes outside the moved paths may refer to moved content, and moved notes may contain relative references to originals that remain elsewhere. The preview counts ordinary Note documents with updates. Recognized WikiLinks, inline and reference-style Markdown links and images, supported Vault image links, and standalone Snippet and Include directives are handled. Shared reference definitions are updated once, without altering labels or titles. The rewrite preserves anchors, aliases and resource parameters; nested Includes resolve relative paths from their own source. Board IDs, external URLs, code blocks, and Diary bodies are not rewritten.

Raw HTML (other than standalone Include) and files that cannot be decoded are outside automatic maintenance. If a relevant path cannot be safely located, or a move would accidentally bind an unresolved link, updating references is blocked. Review the reported source or explicitly proceed without rewriting; that option can leave links pointing to prior paths.

Nuvyn does not currently provide a standalone knowledge-graph view. Historical design plans for one are preserved in the [archive](../archive/specs/2026-06-13-knowledge-graph-design.md), but they do not describe a shipped feature.

Use [Knowledge Integrity](knowledge-integrity.md) to inspect saved Note references after moves, imports or external edits. The report can open the affected source at the original reference.
