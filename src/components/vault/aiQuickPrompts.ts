import type { WorkspaceKind } from '../../lib/workspace'

export interface AiQuickPrompt {
  label: string
  text: string
}

type Translator = (key: string) => string

interface PromptGroup {
  hint: string
  prompts: readonly [string, string][]
}

const noteWithDocument: PromptGroup = {
  hint: 'ai.empty_hint_note',
  prompts: [
    ['quick_prompts.with_note.summarize.label', 'quick_prompts.with_note.summarize.text'],
    ['quick_prompts.with_note.find_related.label', 'quick_prompts.with_note.find_related.text'],
    ['quick_prompts.with_note.suggest_tidy.label', 'quick_prompts.with_note.suggest_tidy.text'],
  ],
}

const noteWithoutDocument: PromptGroup = {
  hint: 'ai.empty_hint_vault',
  prompts: [
    ['quick_prompts.no_note.browse.label', 'quick_prompts.no_note.browse.text'],
    ['quick_prompts.no_note.find_unprocessed.label', 'quick_prompts.no_note.find_unprocessed.text'],
    ['quick_prompts.no_note.suggest_tidy.label', 'quick_prompts.no_note.suggest_tidy.text'],
  ],
}

const workspaceGroups: Record<'ledger', PromptGroup> = {
  ledger: {
    hint: 'ai.empty_hint_ledger',
    prompts: [
      ['quick_prompts.ledger.review.label', 'quick_prompts.ledger.review.text'],
      ['quick_prompts.ledger.spending.label', 'quick_prompts.ledger.spending.text'],
      ['quick_prompts.ledger.trend.label', 'quick_prompts.ledger.trend.text'],
    ],
  },
}

export function resolveAiQuickPrompts(options: {
  workspace: WorkspaceKind
  hasActiveNote: boolean
  t: Translator
}): { prompts: AiQuickPrompt[]; emptyHint: string } {
  const { workspace, hasActiveNote, t } = options
  let group: PromptGroup | null = null

  if (workspace === 'vault') group = hasActiveNote ? noteWithDocument : noteWithoutDocument
  else if (workspace === 'ledger') group = workspaceGroups.ledger

  return {
    prompts: group?.prompts.map(([label, text]) => ({ label: t(label), text: t(text) })) ?? [],
    emptyHint: t(group?.hint ?? 'ai.empty_hint_general'),
  }
}
