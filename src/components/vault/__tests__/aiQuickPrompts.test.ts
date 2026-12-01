import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useI18n } from '../../../composables/useI18n'
import { resolveAiQuickPrompts } from '../aiQuickPrompts'

const { t, setLocale } = useI18n()

describe('AI quick prompts by workspace', () => {
  beforeEach(() => setLocale('zh'))
  afterEach(() => setLocale('zh'))

  it('keeps the existing Note prompt groups and only uses Note context in Note', () => {
    const withNote = resolveAiQuickPrompts({ workspace: 'vault', hasActiveNote: true, t })
    const withoutNote = resolveAiQuickPrompts({ workspace: 'vault', hasActiveNote: false, t })

    expect(withNote.prompts.map(({ label }) => label)).toEqual(['提炼要点', '查找关联', '优化笔记'])
    expect(withNote.prompts[0]?.text).toBe(t('quick_prompts.with_note.summarize.text'))
    expect(withNote.emptyHint).toBe('可以结合当前笔记和知识库提供帮助。')
    expect(withoutNote.prompts.map(({ label }) => label)).toEqual(['概览知识库', '找待整理笔记', '规划整理'])
    expect(withoutNote.emptyHint).toBe('可以帮助你查找知识和整理笔记。')
  })

  it('offers no AI prompts for Diary or Board workspaces', () => {
    for (const workspace of ['diary', 'board'] as const) {
      const result = resolveAiQuickPrompts({ workspace, hasActiveNote: false, t })
      expect(result.prompts).toEqual([])
      expect(result.emptyHint).toBe(t('ai.empty_hint_general'))
    }
  })

  it('describes Ledger analysis and leaves Board without AI prompts', () => {
    const ledger = resolveAiQuickPrompts({ workspace: 'ledger', hasActiveNote: false, t })
    const board = resolveAiQuickPrompts({ workspace: 'board', hasActiveNote: false, t })

    expect(ledger.prompts.map(({ label }) => label)).toEqual(['分析本月收支', '分析我的消费结构', '查看近期财务趋势'])
    expect(ledger.emptyHint).toBe('了解你的财务状况，合理规划每一笔钱。')
    expect(board.prompts).toEqual([])
    expect(board.emptyHint).toBe(t('ai.empty_hint_general'))
  })

  it('resolves translated prompts and hints in English', () => {
    setLocale('en')
    const result = resolveAiQuickPrompts({ workspace: 'ledger', hasActiveNote: false, t })

    expect(result.prompts.map(({ label }) => label)).toEqual([
      'Analyze this month’s cashflow', 'Analyze spending breakdown', 'Review financial trends',
    ])
    expect(result.prompts[0]?.text).toBe(t('quick_prompts.ledger.review.text'))
    expect(result.emptyHint).toBe('Understand your finances and plan where your money goes.')
  })

  it('does not show Note prompts when there is no active workspace', () => {
    const result = resolveAiQuickPrompts({ workspace: null, hasActiveNote: true, t })

    expect(result.prompts).toEqual([])
    expect(result.emptyHint).toBe('可以和我讨论一般问题。')
  })
})
