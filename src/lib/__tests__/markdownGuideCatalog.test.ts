// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { MARKDOWN_SLASH_COMMANDS } from '../../components/vault/monacoMarkdown'
import { FLEX_GUIDE_PARAMETERS } from '../../../shared/markdown/markdownContainers'
import { render } from '../markdown'
import {
  getMarkdownGuideCategories,
  markdownGuideResourceResolver,
  markdownGuideSourcePath,
  getMarkdownGuideReference,
  getMarkdownGuideSource,
  type MarkdownGuideEntry,
  searchMarkdownGuide,
} from '../markdownGuide'

function previewSources(entry: MarkdownGuideEntry): string {
  return entry.examples.filter((example) => example.preview !== false).map((example) => example.source).join('\n\n')
}

describe('Markdown guide catalog', () => {
  it('groups the live Monaco slash-command registry into one searchable guide entry', () => {
    for (const locale of ['zh', 'en'] as const) {
      const commands = getMarkdownGuideCategories(locale).find((category) => category.id === 'editor')!
        .entries.filter((entry) => entry.id === 'quick-commands')
      expect(commands).toHaveLength(1)
      expect(commands[0]!.examples).toEqual([])
      for (const command of MARKDOWN_SLASH_COMMANDS) {
        expect(getMarkdownGuideReference(commands[0]!, locale)).toContain(`/${command.label}`)
        expect(searchMarkdownGuide(getMarkdownGuideCategories(locale), `/${command.label}`)).toContainEqual(commands[0])
        expect(searchMarkdownGuide(getMarkdownGuideCategories(locale), command.detail).map((entry) => entry.id)).toContain('quick-commands')
      }
      expect(getMarkdownGuideReference(commands[0]!, locale)).not.toContain('${1:')
      expect(getMarkdownGuideCategories(locale).flatMap((category) => category.entries).some((entry) => entry.id.startsWith('slash-'))).toBe(false)
    }
  })

  it('searches English names, Chinese names and Flex parameter names', () => {
    const zh = getMarkdownGuideCategories('zh')
    const en = getMarkdownGuideCategories('en')
    expect(searchMarkdownGuide(zh, '列表').map((entry) => entry.id)).toContain('basic-blocks')
    expect(searchMarkdownGuide(zh, 'Markdown basics').map((entry) => entry.id)).toContain('basic-blocks')
    expect(searchMarkdownGuide(en, 'footnote').map((entry) => entry.id)).toContain('text-extensions')
    expect(searchMarkdownGuide(en, 'basis').map((entry) => entry.id)).toEqual(['flex'])
  })

  it('distinguishes common Markdown extensions and renders the hard-break example', async () => {
    const basics = getMarkdownGuideCategories('zh').flatMap((category) => category.entries).find((entry) => entry.id === 'basic-blocks')!
    const textExtensions = getMarkdownGuideCategories('zh').flatMap((category) => category.entries).find((entry) => entry.id === 'text-extensions')!
    expect(basics.usage).toContain('通用 Markdown 扩展')
    expect(textExtensions.usage).toContain('通用 Markdown 扩展')

    const html = await render(previewSources(basics))
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('p br')).not.toBeNull()
    expect(doc.body.textContent).toContain('下一行仍在同一段落内。')
  })

  it('documents Flex defaults and every value accepted by the parser', () => {
    const flex = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((entry) => entry.id === 'flex')!
    const table = getMarkdownGuideReference(flex, 'en')
    expect(table).toContain('| Parameter | Purpose | Allowed values | Default |')
    expect(flex.constraints).toContain('direction sets the main axis')
    expect(flex.constraints).toContain('items aligns items on each line’s cross axis')
    expect(flex.constraints).toContain('content aligns wrapped lines as a group')
    for (const parameter of FLEX_GUIDE_PARAMETERS) {
      expect(table).toContain(`\`${parameter.name}\``)
      expect(table).toContain(`\`${parameter.defaultValue}\``)
      for (const value of parameter.allowedValues) expect(table).toContain(`\`${value}\``)
    }
  })

  it('renders the nested responsive Flex examples through the production Markdown parser', async () => {
    const flex = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((entry) => entry.id === 'flex')!
    const html = await render(previewSources(flex))
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const containers = Array.from(doc.querySelectorAll<HTMLElement>('.nuvyn-flex'))

    expect(containers.length).toBeGreaterThanOrEqual(4)
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-direction-row'))).toBe(true)
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-direction-column'))).toBe(true)
    expect(doc.querySelector('.nuvyn-flex-item-grow-2.nuvyn-flex-item-basis-33-33')).not.toBeNull()
    expect(doc.querySelector('.nuvyn-flex-item-grow-1.nuvyn-flex-item-basis-33-33')).not.toBeNull()
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-wrap-wrap'))).toBe(true)
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-mobile-stack'))).toBe(true)
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-mobile-preserve'))).toBe(true)
  })

  it('renders guide Snippet and Include examples from its fixed allowlist only', async () => {
    const categories = getMarkdownGuideCategories('en')
    const entries = categories.flatMap((category) => category.entries)
    const snippet = entries.find((entry) => entry.id === 'snippet')!
    const include = entries.find((entry) => entry.id === 'include')!
    const parser = new DOMParser()
    const documents = await Promise.all([...snippet.examples, ...include.examples].map(async ({ source }) => {
      const html = await render(source, {
        sourcePath: markdownGuideSourcePath,
        resourceResolver: markdownGuideResourceResolver,
      })
      return parser.parseFromString(html, 'text/html')
    }))
    for (const doc of documents) expect(doc.querySelector('.markdown-resource-error')).toBeNull()
    const [whole, range, multiple, region, root, relative, nested] = documents
    expect(whole?.querySelector('pre code')?.textContent).toContain('// #region greeting')
    expect(range?.querySelector('pre code')?.textContent).toContain('return `Hello, ${name}`')
    expect(multiple?.querySelectorAll('pre code')).toHaveLength(2)
    expect(multiple?.querySelector('pre code')?.textContent).toContain('export const answer = 42')
    expect(region?.querySelectorAll('pre code')).toHaveLength(2)
    expect(region?.querySelector('pre code')?.textContent).toContain('// #endregion greeting')
    expect(region?.querySelector('pre:last-child code')?.textContent).toContain('export function greet')
    for (const doc of [root, relative]) expect(doc?.body.textContent).toContain('fixed in-memory guide fixture')
    expect(nested?.body.textContent).toContain('Relative Include paths resolve from the file that contains the directive.')

    await expect(markdownGuideResourceResolver.read({ kind: 'include', path: 'inbox/private.md' })).rejects.toThrow()
    await expect(markdownGuideResourceResolver.read({ kind: 'snippet', path: 'markdown-guide/part.md' })).rejects.toThrow()
  })

  it('demonstrates every colon container and differentiates GitHub Alerts', async () => {
    const containers = getMarkdownGuideCategories('zh').flatMap((category) => category.entries).find((entry) => entry.id === 'containers')!
    const html = await render(previewSources(containers))
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('.markdown-container-info')).not.toBeNull()
    expect(doc.querySelector('.markdown-container-tip')).not.toBeNull()
    expect(doc.querySelector('.markdown-container-warning')).not.toBeNull()
    expect(doc.querySelector('.markdown-container-danger')).not.toBeNull()
    const details = Array.from(doc.querySelectorAll<HTMLDetailsElement>('details.markdown-container-details'))
    expect(details.some((item) => !item.open)).toBe(true)
    expect(details.some((item) => item.open)).toBe(true)
    expect(doc.querySelector('.callout.callout-note')).not.toBeNull()
  })

  it('renders labeled Code Groups with plain-code fallback for unknown languages', async () => {
    const entry = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((item) => item.id === 'code-group')!
    const html = await render(previewSources(entry))
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const groups = Array.from(doc.querySelectorAll<HTMLElement>('.nuvyn-code-group'))
    expect(groups.length).toBeGreaterThanOrEqual(2)
    expect(groups.some((group) => group.textContent?.includes('This is still a labeled, closed code fence.'))).toBe(true)

    const incomplete = await render('::: code-group\n\n```js [JavaScript]\nconst answer = 42\n\n:::')
    const incompleteDoc = new DOMParser().parseFromString(incomplete, 'text/html')
    expect(incompleteDoc.body.textContent).toContain('::: code-group')
    expect(incompleteDoc.body.textContent).toContain('const answer = 42')
  })

  it('marks Board references as source-only rather than mounting live Board data', () => {
    const board = getMarkdownGuideCategories('zh').flatMap((category) => category.entries).find((entry) => entry.id === 'board-embed')!
    expect(board.examples[0]?.preview).toBe(false)
    expect(previewSources(board)).toBe('')
    expect(getMarkdownGuideSource(board.examples[0]!)).toContain('](board:')
  })

  it('keeps user Vault image examples source-only', () => {
    const image = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((entry) => entry.id === 'vault-images')!
    expect(image.examples[0]?.preview).toBe(false)
    expect(previewSources(image)).toBe('')
    expect(getMarkdownGuideSource(image.examples[0]!)).toContain('![架构图](../attachments/images/architecture.png)')
  })
})
