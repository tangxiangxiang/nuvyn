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
