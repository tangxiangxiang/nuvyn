import matter from 'gray-matter'

/** A Note is data, even when imported from another author. Keep gray-matter's
 * framing and YAML/JSON behavior, but never dispatch document text to its
 * built-in JavaScript evaluator. The upstream engine also maps 'js' to
 * 'javascript'; overriding both names makes the boundary explicit. */
const ignoreExecutableMetadata = () => ({})

export default function parseNoteFrontmatter(raw: string) {
  return matter(raw, {
    engines: { js: ignoreExecutableMetadata, javascript: ignoreExecutableMetadata },
  })
}

export function parseLegacyMetadataDate(value: unknown): number | undefined {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime()
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}
