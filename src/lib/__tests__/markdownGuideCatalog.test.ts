// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { MARKDOWN_SLASH_COMMANDS } from '../../components/vault/monacoMarkdown'
import { FLEX_GUIDE_PARAMETERS } from '../markdownContainers'
import { render } from '../markdown'
import {
  getMarkdownGuideCategories,
  markdownGuideResourceResolver,
  markdownGuideSourcePath,
  renderMarkdownGuideArticle,
  searchMarkdownGuide,
} from '../markdownGuide'

describe('Markdown guide catalog', () => {
  it('covers the live Monaco slash-command registry in both locales', () => {
    for (const locale of ['zh', 'en'] as const) {
      const commands = getMarkdownGuideCategories(locale).find((category) => category.id === 'editor')!
        .entries.filter((entry) => entry.id.startsWith('slash-'))
      expect(commands.map((entry) => entry.id)).toEqual(
        MARKDOWN_SLASH_COMMANDS.map((command) => `slash-${command.label.replaceAll(' ', '-')}`),
      )
      expect(commands.every((entry) => entry.title.startsWith('/'))).toBe(true)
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

  it('documents Flex defaults and every value accepted by the parser', () => {
    const flex = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((entry) => entry.id === 'flex')!
    const article = renderMarkdownGuideArticle(flex, 'en')
    for (const parameter of FLEX_GUIDE_PARAMETERS) {
      expect(article).toContain(`\`${parameter.name}\``)
      expect(article).toContain(`\`${parameter.defaultValue}\``)
      for (const value of parameter.allowedValues) expect(article).toContain(`\`${value}\``)
    }
  })

  it('renders the nested responsive Flex examples through the production Markdown parser', async () => {
    const flex = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((entry) => entry.id === 'flex')!
    const html = await render(renderMarkdownGuideArticle(flex, 'en'))
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const containers = Array.from(doc.querySelectorAll<HTMLElement>('.nuvyn-flex'))

    expect(containers.length).toBeGreaterThanOrEqual(4)
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-direction-row'))).toBe(true)
    expect(containers.some((container) => container.classList.contains('nuvyn-flex-direction-column'))).toBe(true)
    expect(doc.querySelector('.nuvyn-flex-item-grow-1.nuvyn-flex-item-basis-50')).not.toBeNull()
    expect(doc.querySelector('img')).toBeNull()
    expect(doc.body.textContent).toContain('![架构图 A](@/attachments/images/a.png)')
    expect(doc.body.textContent).toContain('![架构图 B](@/attachments/images/b.png)')
  })

  it('renders guide Snippet and Include examples from its fixed allowlist only', async () => {
    const categories = getMarkdownGuideCategories('en')
    const entries = categories.flatMap((category) => category.entries)
    const snippet = entries.find((entry) => entry.id === 'snippet')!
    const snippetHtml = await render(renderMarkdownGuideArticle(snippet, 'en'), {
      sourcePath: markdownGuideSourcePath,
      resourceResolver: markdownGuideResourceResolver,
    })
    const snippetDoc = new DOMParser().parseFromString(snippetHtml, 'text/html')
    expect(Array.from(snippetDoc.querySelectorAll('pre[data-language="typescript"] code'))
      .some((code) => code.textContent?.includes('return `Hello, ${name}`'))).toBe(true)

    const include = entries.find((entry) => entry.id === 'include')!
    const includeHtml = await render(renderMarkdownGuideArticle(include, 'en'), {
      sourcePath: markdownGuideSourcePath,
      resourceResolver: markdownGuideResourceResolver,
    })
    const includeDoc = new DOMParser().parseFromString(includeHtml, 'text/html')
    expect(includeDoc.body.textContent).toContain('This content comes from a fixed in-memory guide fixture.')

    await expect(markdownGuideResourceResolver.read({ kind: 'include', path: 'inbox/private.md' })).rejects.toThrow()
    await expect(markdownGuideResourceResolver.read({ kind: 'snippet', path: 'markdown-guide/part.md' })).rejects.toThrow()
  })

  it('marks Board references as source-only rather than mounting live Board data', () => {
    const board = getMarkdownGuideCategories('zh').flatMap((category) => category.entries).find((entry) => entry.id === 'board-embed')!
    expect(board.preview).toBe(false)
    expect(renderMarkdownGuideArticle(board, 'zh')).toContain('不运行可能访问真实用户数据的预览')
  })

  it('keeps user Vault image examples source-only', () => {
    const image = getMarkdownGuideCategories('en').flatMap((category) => category.entries).find((entry) => entry.id === 'vault-images')!
    const article = renderMarkdownGuideArticle(image, 'en')
    expect(image.preview).toBe(false)
    expect(article).toContain('![架构图](../attachments/images/architecture.png)')
    expect(article).toContain('without running a preview')
  })
})
