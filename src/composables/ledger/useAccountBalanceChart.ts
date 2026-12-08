import { computed, nextTick, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { init, use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { LineSeriesOption } from 'echarts/charts'
import type { GridComponentOption, TooltipComponentOption } from 'echarts/components'
import type { ComposeOption, ECharts } from 'echarts/core'
import type { LedgerAccountBalanceTrendPoint, LedgerAccountDto } from '../../../shared/ledgerProtocol'
import { formatLedgerMoney } from '../../features/ledger/money'
import type { Theme } from '../useTheme'

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

type LedgerBalanceChartOption = ComposeOption<
  | LineSeriesOption
  | GridComponentOption
  | TooltipComponentOption
>

export function useAccountBalanceChart(
  trendPoints: Readonly<Ref<readonly LedgerAccountBalanceTrendPoint[]>>,
  account: Readonly<Ref<Pick<LedgerAccountDto, 'currency' | 'currencyExponent' | 'nature'> | null>>,
  theme: Readonly<Ref<Theme>>,
  balanceTrendPlot: Readonly<Ref<HTMLElement | null>>,
  balanceTrendReveal: Readonly<Ref<HTMLElement | null>>,
) {
  const balanceTrendChart = shallowRef<ECharts | null>(null)
  let balanceTrendResizeObserver: ResizeObserver | null = null
  let balanceChartRenderSequence = 0
  let balanceChartRevealAnimation: Animation | null = null

  const balanceTrend = computed(() => trendPoints.value.map((point) => ({
    ...point,
    label: point.date,
  })))
  const balanceTrendValueCount = computed(() =>
    balanceTrend.value.filter((point) => point.balanceMinor !== null).length)
  const balanceTrendIsEmpty = computed(() =>
    balanceTrend.value.length > 0 && balanceTrendValueCount.value === 0)

  function balanceChartToken(name: string, fallback: string): string {
    const element = balanceTrendPlot.value
    if (element === null || typeof getComputedStyle !== 'function') return fallback
    const value = getComputedStyle(element).getPropertyValue(name).trim()
    return value === '' ? fallback : value
  }

  function balanceTooltip(params: unknown): string {
    const entry = Array.isArray(params) ? params[0] : params
    const dataIndex = (entry as { dataIndex?: unknown } | null | undefined)?.dataIndex
    if (typeof dataIndex !== 'number') return ''
    const point = balanceTrend.value[dataIndex]
    if (point === undefined || point.balanceMinor === null) return ''
    return `<strong>${point.label}</strong><br/>余额：${formatLedgerMoney(point.balanceMinor, account.value?.currency ?? 'CNY')}`
  }

  function buildBalanceChartOption(): LedgerBalanceChartOption {
    const points = balanceTrend.value
    const balances = points.map((point) => point.balanceMinor)
    const visibleBalances = balances.filter((balance) => balance !== null)
    const minBalance = visibleBalances.length ? Math.min(...visibleBalances) : 0
    const maxBalance = visibleBalances.length ? Math.max(...visibleBalances) : 0
    const balanceSpan = maxBalance - minBalance
    // Keep small changes from filling the chart while leaving room for larger moves.
    const majorUnit = 10 ** (account.value?.currencyExponent ?? 2)
    const balanceMagnitude = Math.max(Math.abs(minBalance), Math.abs(maxBalance))
    const minimumSpan = Math.max(majorUnit, balanceMagnitude * 0.05)
    const axisPadding = Math.ceil(Math.max(balanceSpan * 0.1, (minimumSpan - balanceSpan) / 2))
    const trendColor = account.value?.nature === 'liability'
      ? balanceChartToken('--ledger-liability', '#b42318')
      : balanceChartToken('--ledger-income', '#15803d')
    const text = balanceChartToken('--text-muted', '#6b7280')
    const textHeading = balanceChartToken('--text-h', '#111827')
    const border = balanceChartToken('--border', '#e5e7eb')
    const grid = balanceChartToken('--border', '#edf0f4')
    const surface = balanceChartToken('--bg-soft', '#ffffff')
    const lastPointIndex = Math.max(points.length - 1, 0)
    const labelCount = points.length <= 7 ? points.length : 7
    const labelStep = labelCount > 1 ? lastPointIndex / (labelCount - 1) : 1
    return {
      animation: false,
      grid: { top: 14, left: 0, right: balanceTrendValueCount.value === 1 ? 5 : 0, bottom: 28, containLabel: false },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: border, type: 'dashed' } },
        backgroundColor: surface,
        borderColor: border,
        extraCssText: 'box-shadow:0 8px 24px rgba(0,0,0,.08);border-radius:8px',
        textStyle: { color: textHeading, fontSize: 12 },
        formatter: balanceTooltip,
      },
      xAxis: {
        type: 'category',
        data: points.map((point) => point.label),
        boundaryGap: false,
        axisTick: { show: false },
        axisLine: { onZero: false, lineStyle: { color: border } },
        axisLabel: {
          color: text,
          fontSize: 11,
          interval: 0,
          hideOverlap: true,
          margin: 10,
          formatter: (value: string, index: number) => {
            if (points.length <= 7) return value
            const nearestLabelIndex = Math.round(index / labelStep) * labelStep
            return index === 0 || index === lastPointIndex || Math.abs(index - nearestLabelIndex) < 0.01 ? value : ''
          },
        },
      },
      yAxis: {
        type: 'value',
        splitNumber: 3,
        scale: true,
        min: minBalance - axisPadding,
        max: maxBalance + axisPadding,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
        splitLine: { lineStyle: { color: grid, type: 'dashed' } },
      },
      series: [
        {
          name: '账户余额',
          type: 'line',
          data: balances,
          smooth: false,
          symbol: 'circle',
          symbolSize: 7,
          showSymbol: balanceTrendValueCount.value === 1,
          connectNulls: false,
          lineStyle: { color: trendColor, width: 2.5 },
          itemStyle: { color: surface, borderColor: trendColor, borderWidth: 2 },
          areaStyle: { color: trendColor, opacity: .12 },
        },
      ],
    }
  }

  function applyBalanceChartOption(): void {
    balanceTrendChart.value?.setOption(buildBalanceChartOption(), { notMerge: true })
  }

  function playBalanceChartAnimation(): void {
    const chart = balanceTrendChart.value
    const reveal = balanceTrendReveal.value
    const pointCount = balanceTrend.value.length
    if (chart === null || reveal === null || pointCount === 0) return
    chart.setOption(buildBalanceChartOption(), { notMerge: true })
    balanceChartRevealAnimation?.cancel()
    balanceChartRevealAnimation = reveal.animate(
      [
        { width: '0%' },
        { width: '100%' },
      ],
      { duration: 1400, easing: 'linear' },
    )
    balanceChartRevealAnimation.addEventListener('finish', () => {
      balanceChartRevealAnimation = null
    }, { once: true })
  }

  function createBalanceChart(): void {
    const element = balanceTrendPlot.value
    const reveal = balanceTrendReveal.value
    const chartWidth = reveal?.parentElement?.clientWidth ?? 0
    if (element === null || reveal === null || chartWidth === 0) return
    element.style.width = `${chartWidth}px`
    if (balanceTrendChart.value?.getDom() === element) return
    if (balanceTrendChart.value !== null) destroyBalanceChart()
    balanceTrendChart.value = init(element)
    if (typeof ResizeObserver === 'function') {
      balanceTrendResizeObserver = new ResizeObserver(handleBalanceChartResize)
      balanceTrendResizeObserver.observe(reveal.parentElement ?? reveal)
    } else {
      window.addEventListener('resize', handleBalanceChartResize)
    }
  }

  function handleBalanceChartResize(): void {
    const element = balanceTrendPlot.value
    const chartWidth = balanceTrendReveal.value?.parentElement?.clientWidth ?? 0
    if (element !== null && chartWidth > 0) element.style.width = `${chartWidth}px`
    balanceTrendChart.value?.resize()
  }

  function destroyBalanceChart(): void {
    balanceChartRevealAnimation?.cancel()
    balanceChartRevealAnimation = null
    balanceTrendResizeObserver?.disconnect()
    balanceTrendResizeObserver = null
    window.removeEventListener('resize', handleBalanceChartResize)
    balanceTrendChart.value?.dispose()
    balanceTrendChart.value = null
  }

  async function replayBalanceChart(): Promise<void> {
    const sequence = ++balanceChartRenderSequence
    destroyBalanceChart()
    await nextTick()
    if (sequence !== balanceChartRenderSequence) return
    if (balanceTrendValueCount.value === 0) {
      destroyBalanceChart()
      return
    }
    createBalanceChart()
    playBalanceChartAnimation()
  }

  watch(balanceTrend, () => { void replayBalanceChart() }, { flush: 'post' })
  watch(() => theme.value, applyBalanceChartOption, { flush: 'post' })

  onBeforeUnmount(() => {
    balanceChartRenderSequence += 1
    destroyBalanceChart()
  })

  return { balanceTrendIsEmpty }
}
