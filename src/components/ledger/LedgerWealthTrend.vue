<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { LineChart, type LineSeriesOption } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import type { GridComponentOption, LegendComponentOption, TooltipComponentOption } from 'echarts/components'
import { init, use, type ComposeOption, type ECharts } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { LedgerWealthTrendDto, LedgerWealthTrendPoint } from '../../../shared/ledgerProtocol'
import { useTheme } from '../../composables/useTheme'
import { formatLedgerMoney } from '../../features/ledger/money'

use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

type ChartOption = ComposeOption<LineSeriesOption | GridComponentOption | LegendComponentOption | TooltipComponentOption>

const props = defineProps<{ trend: LedgerWealthTrendDto; today: string }>()
const metrics = [
  { key: 'assetTotalMinor', label: '总资产', token: '--ledger-transfer', fallback: '#005fb8' },
  { key: 'liabilityTotalMinor', label: '总负债', token: '--ledger-repayment', fallback: '#7c3aed' },
  { key: 'netWorthMinor', label: '净资产', token: '--ledger-income', fallback: '#18794e' },
] as const
const noHistory = '暂无账务历史'
const plot = ref<HTMLElement | null>(null)
const { theme } = useTheme()
let chart: ECharts | undefined
let observer: ResizeObserver | undefined

function money(minor: number): string {
  return formatLedgerMoney(minor, props.trend.currency)
}

function monthLabel(point: LedgerWealthTrendPoint): string {
  const [year, month] = point.month.split('-')
  const label = `${year}年${Number(month)}月`
  if (!point.isPartial) return label
  return props.trend.anchorDate === props.today
    ? `${label} · 截至当前`
    : `${label} · 截至${Number(props.trend.anchorDate.slice(-2))}日`
}

function tooltip(params: unknown): string {
  const entry = Array.isArray(params) ? params[0] : params
  const index = (entry as { dataIndex?: number } | undefined)?.dataIndex
  const point = index === undefined ? undefined : props.trend.points[index]
  if (!point) return ''
  return [
    monthLabel(point),
    ...(point.hasData
      ? metrics.map(({ key, label }) => `${label}  ${point[key] === null ? '—' : money(point[key])}`)
      : [noHistory]),
  ].map((line) => {
    const text = line.replace(/[&<>]/g, (char) => char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;')
    return `<div>${text}</div>`
  }).join('')
}

function option(element: HTMLElement): ChartOption {
  const styles = getComputedStyle(element)
  const color = (token: string, fallback: string) => styles.getPropertyValue(token).trim() || fallback
  const muted = color('--text-muted', '#6b7280')
  const border = color('--border', '#e5e7eb')
  const labels = { color: muted, fontSize: 11 }
  const allZero = props.trend.points.every((point) => metrics.every(({ key }) => !point[key]))
  return {
    grid: { top: 38, left: 8, right: 8, bottom: 4, containLabel: true },
    legend: { top: 0, left: 'center', itemWidth: 12, itemHeight: 9, textStyle: labels },
    tooltip: {
      trigger: 'axis',
      renderMode: 'html',
      className: 'ledger-wealth-tooltip',
      extraCssText: 'line-height:19px;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.08)',
      confine: true,
      axisPointer: { type: 'line', lineStyle: { color: border, type: 'dashed' } },
      backgroundColor: color('--bg', '#fff'),
      borderColor: border,
      textStyle: { color: color('--text-h', '#111827'), fontSize: 12, lineHeight: 19 },
      formatter: tooltip,
    },
    xAxis: {
      type: 'category',
      boundaryGap: true,
      data: props.trend.points.map(({ month }) => month.replace('-', '/')),
      axisTick: { show: false },
      axisLine: { onZero: true, lineStyle: { color: muted } },
      axisLabel: { ...labels, hideOverlap: true, margin: 8 },
    },
    yAxis: {
      type: 'value',
      splitNumber: 3,
      ...(allZero ? { min: 0, max: 10 ** props.trend.currencyExponent } : {}),
      axisLabel: {
        ...labels,
        formatter(value: number) {
          const minor = Math.round(value)
          return Number.isSafeInteger(minor) ? money(minor) : ''
        },
      },
      splitLine: { lineStyle: { color: border } },
    },
    series: metrics.map(({ key, label, token, fallback }) => ({
      type: 'line',
      name: label,
      color: color(token, fallback),
      smooth: false,
      connectNulls: false,
      symbolSize: 5,
      data: props.trend.points.map((point) => point[key]),
    })),
  }
}

function updateChart(): void {
  if (plot.value) chart?.setOption(option(plot.value), { notMerge: true })
}

function resize(): void {
  chart?.resize()
}

onMounted(() => {
  if (!plot.value) return
  chart = init(plot.value)
  updateChart()
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(resize)
    observer.observe(plot.value)
  } else {
    window.addEventListener('resize', resize)
  }
})

watch([() => props.trend, () => props.today, theme], updateChart, { flush: 'post' })

onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', resize)
  chart?.dispose()
})
</script>

<template>
  <div data-testid="ledger-wealth-trend">
    <div ref="plot" class="ledger-wealth-plot" data-testid="ledger-wealth-trend-canvas" aria-hidden="true" />
    <div class="sr-only">
      <table>
        <caption>资产趋势：每月账面资产、负债及净资产</caption>
        <thead>
          <tr>
            <th scope="col">月份</th>
            <th v-for="metric in metrics" :key="metric.key" scope="col">{{ metric.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="point in trend.points" :key="point.month">
            <th scope="row">{{ monthLabel(point) }}</th>
            <template v-if="point.hasData">
              <td v-for="{ key } in metrics" :key="key">{{ point[key] === null ? '—' : money(point[key]) }}</td>
            </template>
            <td v-else colspan="3">{{ noHistory }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.ledger-wealth-plot { width: 100%; height: 280px; }
@media (max-width: 760px) {
  .ledger-wealth-plot { height: 230px; }
}
</style>
