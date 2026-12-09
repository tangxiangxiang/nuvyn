// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { analyzeMarkdownDependencies } from '../../../shared/markdown/markdownDependencies'
import { render } from '../markdown'
import { getMarkdownGuideCategories } from '../markdownGuide'

async function parse(markdown: string, options?: Parameters<typeof render>[1]) {
  return new DOMParser().parseFromString(await render(markdown, options), 'text/html')
}

describe('Markdown inline badges', () => {
  it('renders all presets through the guide examples, including heading text and table cells', async () => {
    const entry = getMarkdownGuideCategories('zh').flatMap(({ entries }) => entries)
      .find(({ id }) => id === 'badge')!
    const doc = await parse(entry.examples.map(({ source }) => source).join('\n\n'))
    const types = Array.from(doc.querySelectorAll('.nuvyn-badge'), (badge) => badge.classList[1])
    expect(types.slice(0, 6)).toEqual(['default', 'info', 'success', 'warning', 'danger', 'purple']
      .map((type) => `nuvyn-badge-${type}`))
    expect(doc.querySelector('h2#api-v2-0 .nuvyn-badge')?.textContent).toBe('v2.0')
    expect(doc.querySelector('td .nuvyn-badge-purple')?.textContent).toBe('精通')
  })

  it('renders badges in list, callout, Flex, and Include content', async () => {
    const doc = await parse([
      '- :badge[List]{default}', '', '> [!NOTE]', '> :badge[提醒]{warning}', '',
      '::: flex direction=row', ':badge[Flex]{info}', ':::', '',
      '<!--@include: ./part.md-->',
    ].join('\n'), {
      sourcePath: 'inbox/main',
      resourceResolver: {
        read: async ({ kind, path }) => ({ kind, path, content: ':badge[42]{purple}' }),
      },
    })
    expect(doc.querySelector('li .nuvyn-badge-default')?.textContent).toBe('List')
    expect(doc.querySelector('.callout .nuvyn-badge-warning')?.textContent).toBe('提醒')
    expect(doc.querySelector('.nuvyn-flex .nuvyn-badge-info')?.textContent).toBe('Flex')
    expect(doc.querySelector('.nuvyn-badge-purple')?.textContent).toBe('42')
  })

  it('keeps invalid, escaped and code syntax literal', async () => {
    const invalid = [':badge[**invalid**]{other}', ':badge[ ]', ':badge[missing', ':badge[type]{info', ':badge[custom]{style="color:red"}']
    const doc = await parse([
      ...invalid.flatMap((line) => [line, '']),
      String.raw`\:badge[Escaped]{info}`, '',
      '`:badge[Inline]`', '', '```', ':badge[Fenced]', '```', '',
      String.raw`:badge[Array\[1\] and \\]{info}`,
    ].join('\n'))
    expect(doc.querySelectorAll('.nuvyn-badge')).toHaveLength(1)
    expect(doc.querySelector('.nuvyn-badge')?.textContent).toBe('Array[1] and \\')
    for (const line of invalid) expect(doc.body.textContent).toContain(line)
    expect(doc.body.textContent).toContain(':badge[Escaped]{info}')
    expect(doc.querySelector('p code')?.textContent).toBe(':badge[Inline]')
    expect(doc.querySelector('pre code')?.textContent).toContain(':badge[Fenced]')
  })

  it('treats labels as text and strips forged badge classes and provenance', async () => {
    const resolve = vi.fn(() => ({ target: 'note' }))
    const doc = await parse([
      ':badge[<img src=x onerror=alert(1)> [[Note]] :smile: **text**]{info}',
      '',
      '<span class="original nuvyn-badge nuvyn-badge-info" style="color:red" data-nuvyn-badge-provenance="fake">Forged</span>',
    ].join('\n'), { resolver: resolve })
    const badge = doc.querySelector('.nuvyn-badge-info')
    expect(badge?.textContent).toBe('<img src=x onerror=alert(1)> [[Note]] :smile: **text**')
    expect(badge?.children).toHaveLength(0)
    expect(resolve).not.toHaveBeenCalled()
    expect(doc.querySelector('.original')?.className).toBe('original')
    expect(doc.querySelector('[data-nuvyn-badge-provenance], [style], img')).toBeNull()
  })

  it('leaves resource-like labels out of dependency analysis', async () => {
    const read = vi.fn()
    const result = await analyzeMarkdownDependencies(
      ':badge[[[Ignored]] ![Image](./ignored.png)]{info} [[Actual]]',
      'inbox/main',
      { read },
    )
    expect(read).not.toHaveBeenCalled()
    expect(result.dependencies.map(({ target }) => target)).toEqual(['Actual'])
    expect(result.unmapped).toBe(false)
  })
})
