import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { LEDGER_BOOKKEEPING_INPUT_LIMIT } from '../../../shared/ledgerBookkeeping.js'
import { generateText, resolveAiRuntimeConfig, type GenerateTextOpts } from '../../ai/llm.js'
import { getDb } from '../../db.js'
import { bookkeepingInstructions, bookkeepingPrompt, parseBookkeepingOutput, type BookkeepingContext } from '../bookkeeping.js'
import { createLedgerRepository } from '../repository.js'

const requestTimeout = 20_000
const maxOutputTokens = 1024

function loadBookkeepingContext(): BookkeepingContext | null {
  const db = getDb()
  const ledger = createLedgerRepository(db)
  return db.transaction(() => {
    const settings = ledger.getSettings()
    if (!settings) return null
    return {
      currency: settings.baseCurrency, timezone: settings.timezone, now: Date.now(),
      accounts: ledger.listAccounts({ includeArchived: false }).map(({ id, name, nature }) => ({ id, name, nature })),
      categories: ledger.listCategories({ includeArchived: false }).map(({ id, name, kind }) => ({ id, name, kind })),
    }
  })()
}

export function createBookkeepingRoutes({
  getContext = loadBookkeepingContext,
  // Route registration should not bind AI provider dependencies for unrelated endpoints.
  getRuntime = () => resolveAiRuntimeConfig(),
  complete = (options: GenerateTextOpts) => generateText(options),
} = {}) {
  const routes = new Hono()
  routes.post('/', bodyLimit({
    maxSize: 4096,
    onError: c => c.json({ code: 'ledger-bookkeeping-invalid-input' }, 413),
  }), async (c) => {
    const raw = await c.req.json().catch(() => null)
    const text = typeof raw?.text === 'string' ? raw.text.trim() : ''
    if (!text || text.length > LEDGER_BOOKKEEPING_INPUT_LIMIT || Object.keys(raw).length !== 1) {
      return c.json({ code: 'ledger-bookkeeping-invalid-input' }, 400)
    }
    const timeout = AbortSignal.timeout(requestTimeout)
    const signal = AbortSignal.any([c.req.raw.signal, timeout])
    try {
      const context = getContext()
      if (!context?.accounts.length) return c.json({ code: 'ledger-bookkeeping-unavailable' }, 409)
      // Bound the provider input rather than silently truncating and resolving
      // against a partial candidate set.
      const user = bookkeepingPrompt(text, context)
      if (Buffer.byteLength(user) > 24_000) return c.json({ code: 'ledger-bookkeeping-unavailable' }, 409)
      const runtimeConfig = getRuntime()
      if (!runtimeConfig.apiKey) return c.json({ code: 'ledger-bookkeeping-unconfigured' }, 503)
      signal.throwIfAborted()
      const result = await complete({
        runtimeConfig, model: runtimeConfig.model, system: bookkeepingInstructions, user,
        maxTokens: maxOutputTokens, signal, singleRequest: true,
      })
      signal.throwIfAborted()
      const draft = result.finishReason === 'stop' ? parseBookkeepingOutput(result.text, context, text) : null
      if (!draft) return c.json({ code: 'ledger-bookkeeping-invalid-result' }, 422)
      // Resolve names only against the original candidates. An account or
      // category archived while the model was working must not be prefilled.
      const current = getContext()
      if (!current || current.currency !== context.currency || current.timezone !== context.timezone) {
        return c.json({ code: 'ledger-bookkeeping-unavailable' }, 409)
      }
      const activeAccount = (id: string | null) => current.accounts.some(account => account.id === id) ? id : null
      return c.json({
        ...draft,
        accountId: activeAccount(draft.accountId),
        fromAccountId: activeAccount(draft.fromAccountId),
        toAccountId: activeAccount(draft.toAccountId),
        categoryId: current.categories.some(category => category.id === draft.categoryId) ? draft.categoryId : null,
      })
    } catch {
      // Do not expose or log the provider response, raw entry, or prompt.
      if (timeout.aborted) return c.json({ code: 'ledger-bookkeeping-timeout' }, 504)
      return c.json({ code: 'ledger-bookkeeping-failed' }, 502)
    }
  })
  return routes
}
