import { Temporal } from '@js-temporal/polyfill'
import { currencyExponentFor, formatMinorToDecimal } from '../../shared/ledgerCurrency.js'
import { financeCoverageNotice, type FinanceObservedFact } from './finance-agent.js'

export interface FinanceRecoveryScope {
  userContent: string
  today: string
}

type Period = { from: string; to: string }

function requestedPeriods({ userContent, today }: FinanceRecoveryScope): Period[] {
  const dates = userContent.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []
  if (dates.length) {
    if (dates.length !== 2 || !/(?:\bto\b|\bthrough\b|至|到|\s[–—~]\s)/iu.test(userContent)) return []
    try {
      return dates[0]! <= dates[1]!
        ? [{ from: Temporal.PlainDate.from(dates[0]!).toString(), to: Temporal.PlainDate.from(dates[1]!).toString() }]
        : []
    } catch { return [] }
  }
  const now = Temporal.PlainDate.from(today)
  const current = now.with({ day: 1 })
  const previous = current.subtract({ months: 1 })
  const periods: Period[] = []
  if (/本月|这个月|\bthis month\b|\bmonth.to.date\b/iu.test(userContent)) {
    periods.push({ from: current.toString(), to: today })
  }
  if (/上月|上个月|\blast month\b|\bprevious month\b/iu.test(userContent)) {
    periods.push({ from: previous.toString(), to: current.subtract({ days: 1 }).toString() })
  }
  if (/今年|本年|\bthis year\b|\byear.to.date\b/iu.test(userContent)) {
    periods.push({ from: now.with({ month: 1, day: 1 }).toString(), to: today })
  }
  return periods
}

function factsForScope(observations: readonly FinanceObservedFact[], context: FinanceRecoveryScope) {
  const periods = requestedPeriods(context)
  const priority = ({ observation: { query } }: FinanceObservedFact) => {
    const match = 'from' in query ? periods.findIndex(period => query.from === period.from && query.to === period.to) : -1
    const summary = { trend: 0, cashflow: 1, accounts: 1, repayment: 1, wealth: 1, spending: 1, details: 2, categories: 3 }[query.kind]
    return (match < 0 ? periods.length : match) * 4 + summary
  }
  return [...observations].sort((a, b) => priority(a) - priority(b) || a.id - b.id)
}

type Projection = Record<string, unknown>
const number = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)

function projectionFormat(result: Projection) {
  const { currency, currencyExponent } = result
  if (typeof currency !== 'string') return
  try {
    if (currencyExponentFor(currency) !== currencyExponent) return
    return (value: unknown) => number(value) ? `${currency} ${formatMinorToDecimal(value, currency)}` : undefined
  } catch { return }
}

function renderMonthlyTrend(result: Projection, format: NonNullable<ReturnType<typeof projectionFormat>>, chinese: boolean) {
  if (!Array.isArray(result.trend)) return
  const partial = new Set(Array.isArray(result.partialMonths) ? result.partialMonths : [])
  const rows = result.trend.flatMap((point: Projection) => {
    const { month, incomeMinor, expenseMinor, repaymentMinor } = point
    const amounts = [incomeMinor, expenseMinor, repaymentMinor].map(format)
    if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month) || amounts.some(amount => amount === undefined)) return []
    const label = partial.has(month) ? month + (chinese ? '（部分月份）' : ' (partial)') : month
    return [`| ${label} | ${amounts.join(' | ')} |`]
  })
  if (!rows.length) return
  const header = chinese ? '| 月份 | 收入 | 支出 | 还款本金 |' : '| Month | Income | Expenses | Repayment principal |'
  return [header, '| --- | ---: | ---: | ---: |', ...rows].join('\n')
}

export function renderFinanceFactsFallback(
  observations: readonly FinanceObservedFact[],
  limits: Parameters<typeof financeCoverageNotice>[0],
  chinese: boolean,
  context: FinanceRecoveryScope,
) {
  const title = chinese
    ? 'AI 未能完成分析，以下为已核实的账本数据摘要。'
    : 'The AI could not complete the analysis. This is a summary of verified Ledger data.'
  const desired = requestedPeriods(context)
  const seen = new Set<string>()
  const sections: string[] = []
  const types = new Set<string>()
  const scopes = new Set<string>()
  const knownScopes = new Set<string>()
  let availableSections = 0
  const currentMonth = context.today.slice(0, 7)
  for (const { observation: { query, result: projection } } of factsForScope(observations, context)) {
    const result = projection as Projection
    const period = 'from' in query && query.from && query.to ? `${query.from} → ${query.to}` : undefined
    if (period) knownScopes.add(period)
    const key = `${query.kind}:${period ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    if (desired.length && (!('from' in query) || !desired.some(p => p.from === query.from && p.to === query.to))) continue
    const format = projectionFormat(result)
    if (!format) continue
    const summary = result.summary as Projection | undefined
    const overview = result.overview as Projection | undefined
    const facts: Array<[string, string, unknown]> = []
    let label = period ? (chinese ? `统计范围：${period.replace(' → ', ' 至 ')}` : `Period: ${period}`) : ''
    if (query.kind === 'cashflow' && summary) {
      facts.push(
        ['收入', 'Income', summary.incomeMinor], ['支出', 'Expenses', summary.expenseMinor],
        ['还款本金', 'Repayment principal', summary.repaymentMinor],
        ['净还款利息', 'Net repayment interest', summary.repaymentInterestNetMinor],
        ['收支结余（扣除还款本金前）', 'Cashflow balance (before repayment principal)', summary.balanceMinor],
        ['还款后结余', 'Balance after repayment', summary.balanceAfterRepaymentMinor],
      )
    } else if (query.kind === 'repayment' && summary) {
      facts.push(['实际还款流出（含统计排除交易）', 'Actual repayment outflow (includes statistics-excluded transactions)', summary.actualRepaymentOutflowMinor])
    } else if (query.kind === 'accounts' && overview) {
      label = chinese ? '当前账户总览（含未来日期入账）' : 'Current account balances (include future-dated entries)'
      facts.push(['总资产', 'Assets', overview.assetTotalMinor], ['总负债', 'Liabilities', overview.liabilityTotalMinor], ['净资产', 'Net worth', overview.netWorthMinor])
    }
    const amounts = facts.flatMap(([zh, en, value]) => {
      const amount = format(value)
      return amount === undefined ? [] : [`${chinese ? zh : en}：${amount}`]
    })
    const trend = query.kind === 'trend' ? renderMonthlyTrend(result, format, chinese) : undefined
    if (!amounts.length && !trend) continue
    availableSections++
    if (sections.length >= 8) continue
    if (period && 'to' in query && query.to?.startsWith(currentMonth) && query.to <= context.today) {
      label += chinese ? '（当月仅覆盖至所列日期）' : ' (current month through the listed date)'
    }
    sections.push(trend ? `${label}\n\n${trend}` : [label, ...amounts].join('\n'))
    types.add(query.kind)
    if (period) scopes.add(period)
  }

  const multipleScopes = knownScopes.size > 1
  const coverage = financeCoverageNotice(limits, chinese).trim()
  if (!sections.length) {
    if (!observations.length) return
    const dates = [...knownScopes].sort().slice(0, 8).join('、')
    return {
      text: [chinese ? 'AI 未能完成分析，也没有可确认与问题匹配的汇总。'
        : 'The AI could not complete the analysis and found no verified summary that could answer the question.',
      dates && (chinese ? `已核实的查询日期范围：${dates}` : `Verified query periods: ${dates}`),
      coverage].filter(Boolean).join('\n\n'),
      types: [...types], multipleScopes,
    }
  }
  const unmatched = desired.some(p => !scopes.has(`${p.from} → ${p.to}`))
  const incomplete = unmatched || availableSections > sections.length || (!desired.length && multipleScopes)
  const notice = chinese
    ? '各统计范围独立展示，可能重叠，未累加；其他所需范围或分析尚未完成。'
    : 'Periods are shown separately and may overlap. They are not added together. Any remaining coverage or analysis is incomplete.'
  return { text: [title, ...sections, incomplete ? notice : '', coverage].filter(Boolean).join('\n\n'), types: [...types], multipleScopes }
}

const scalarFields = [
  'currency', 'currencyExponent', 'timezone', 'scope', 'asOf', 'anchorDate', 'from', 'to', 'generatedAt',
  'summary', 'overview', 'balanceBasis', 'activeTransactionCount', 'excludedFromStatisticsCount',
  'count', 'matchedCount', 'total', 'offset', 'nextOffset', 'searchedAll', 'coverage',
  'omittedExpenseCategoryCount', 'actualTransferTotals', 'accountMovement', 'partialMonths',
] as const
const arrayFields = ['trend', 'points', 'expenseCategories', 'categories', 'accounts', 'largestLiabilities',
  'largestExpenses', 'recurringExpenseExamples', 'transactions'] as const
const transactionFields = ['id', 'type', 'amountMinor', 'occurredAt', 'categoryName', 'accountName',
  'fromAccountName', 'toAccountName', 'payee', 'merchant', 'location', 'transferKind',
  'excludedFromStatistics', 'actual', 'charges', 'noteOmitted', 'note'] as const
const exampleFields = new Set<string>(['largestLiabilities', 'largestExpenses', 'recurringExpenseExamples'])

/** Fit projection summaries first, then add period/category/detail rows in priority order. */
export function financeRecoveryEvidence(
  observations: readonly FinanceObservedFact[],
  context: FinanceRecoveryScope,
  fits: (evidence: string) => boolean,
) {
  const rows: Projection[] = []
  const included: Array<{ row: Projection; source: Projection; arrays: Record<string, Projection> }> = []
  let truncated = false
  const encode = () => JSON.stringify({
    observationsBefore: observations.length,
    observationsRetained: rows.length,
    observationsOmitted: observations.length - rows.length,
    observations: rows,
  })
  for (const { id, observation: { query, result } } of factsForScope(observations, context)) {
    const source = result as Projection
    const row: Projection = { observation: id, query }
    for (const field of scalarFields) if (source[field] !== undefined) row[field] = source[field]
    const arrays: Record<string, Projection> = {}
    for (const field of arrayFields) {
      const values = source[field]
      if (!Array.isArray(values)) continue
      const upstreamPartial = (field === 'expenseCategories' && Number(source.omittedExpenseCategoryCount) > 0)
        || (field === 'transactions' && values.length < Number(source.matchedCount))
        || ((field === 'accounts' || field === 'categories') && values.length < Number(source.count))
      const months = field === 'trend' || field === 'points'
        ? values.map(value => value.month).filter(month => typeof month === 'string') : undefined
      arrays[field] = {
        returned: values.length, retained: 0, allReturnedRetained: values.length === 0,
        ...(upstreamPartial ? { upstreamPartial: true } : {}),
        sampleOnly: upstreamPartial || exampleFields.has(field) || (field === 'transactions' && values.length > 0),
        ...(months?.length ? { omittedMonths: months } : {}),
      }
    }
    if (Object.keys(arrays).length) row.arrayCoverage = arrays
    if (source.summary || source.overview || source.actualTransferTotals || source.accountMovement) {
      row.authoritativeTotalsRetained = true
    }
    rows.push(row)
    if (fits(encode())) included.push({ row, source, arrays })
    else { rows.pop(); truncated = true }
  }
  for (const field of arrayFields) {
    for (const { row, source, arrays } of included) {
      const coverage = arrays[field]
      if (!coverage) continue
      const returned = source[field] as Projection[]
      const includeNote = (row.query as Projection).includeNote === true
      const values = field === 'transactions' ? returned.slice(0, 8).map(value => Object.fromEntries(
        transactionFields.filter(key => value[key] !== undefined && (key !== 'note' || includeNote))
          .map(key => [key, value[key]]),
      )) : returned
      if (!values.length) continue
      const months = coverage.omittedMonths as string[] | undefined
      const initialSample = coverage.sampleOnly
      const setCount = (count: number) => {
        row[field] = values.slice(0, count)
        coverage.retained = count
        coverage.allReturnedRetained = count === returned.length
        coverage.sampleOnly = initialSample || count < returned.length
        if (months) coverage.omittedMonths = months.slice(count)
      }
      let low = 0
      let high = values.length
      while (low < high) {
        const candidate = Math.ceil((low + high) / 2)
        setCount(candidate)
        if (fits(encode())) low = candidate
        else high = candidate - 1
      }
      setCount(low)
      if (!low) delete row[field]
      truncated ||= low < returned.length
    }
  }
  return { evidence: encode(), retained: rows.length, truncated }
}
