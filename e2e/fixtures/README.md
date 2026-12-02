# Browser test fixtures

## `markdown-reading-image.svg`

The 200 × 200 image from the original Markdown reading snapshots is preserved
as a test fixture. Keep its pixels and intrinsic size stable when application
branding and icons change.

## `excalidraw-note-image.svg`

The diagram in this fixture was authored specifically for Nuvyn tests and
exported with the repository-locked `@excalidraw/excalidraw@0.18.0-4e758db`
package. It contains a rectangle, arrow/path, bilingual text, clipping, a
local embedded PNG symbol, and the font data emitted by the real exporter.
It does not contain user artwork or data.

The embedded Virgil font is distributed under SIL Open Font License 1.1; see
the upstream [Excalidraw Virgil font repository](https://github.com/excalidraw/virgil).
