<script setup lang="ts">
/** @fileoverview 报告图表组件，支持纸面印刷模式与常规主题模式渲染。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type * as EChartsModule from 'echarts'
import type { ECharts, EChartsOption } from 'echarts'
import type { ReportSchemas } from '@dt/contracts'
import { observeThemeChange, readToken } from '@dt/tokens'
import {
  REPORT_CHART_HEIGHT_CM,
  REPORT_PRINT_COLORS,
  reportChartOption,
} from '@/features/reports/scripts/reportChartTheme'

const DPR_REBUILD_RATIO = 0.25 // 触发图表重建的像素比变化阈值

const props = withDefaults(
  defineProps<{
    node: ReportSchemas['NodeValue']
    paper?: boolean
    showTitle?: boolean
  }>(),
  { paper: false, showTitle: false },
)

const host = ref<HTMLElement | null>(null)
let echartsLib: typeof EChartsModule | null = null
let chart: ECharts | null = null
let builtDpr = 1
let observer: ResizeObserver | null = null
let disposed = false
let detachTheme: (() => void) | null = null
const textColor = ref('')
const gridColor = ref('')

/** 在非纸面模式下读取当前主题文字与网格颜色。 */
function readColors(): void {
  if (!host.value || props.paper) return
  const fallback = getComputedStyle(host.value).color
  textColor.value = readToken('--text-secondary', fallback, host.value)
  gridColor.value = readToken('--border-subtle', fallback, host.value)
}

/**
 * 计算元素当前显示倍率对应的有效像素比。
 * @param el 图表宿主元素
 */
function effectiveDpr(el: HTMLElement): number {
  const base = window.devicePixelRatio || 1
  const layoutWidth = el.offsetWidth
  if (layoutWidth <= 0) return base
  const rectWidth = el.getBoundingClientRect().width
  if (rectWidth <= 0) return base
  return Math.max(1, Math.min(4, (base * rectWidth) / layoutWidth))
}

const option = computed<EChartsOption>(() =>
  reportChartOption(
    props.node,
    props.paper
      ? REPORT_PRINT_COLORS
      : { text: textColor.value, grid: gridColor.value },
    props.showTitle,
  ),
)

const style = computed(() =>
  props.paper ? { height: `${REPORT_CHART_HEIGHT_CM}cm` } : undefined,
)

/** 初始化并绘制当前图表。 */
function mountChart(): void {
  if (disposed || !host.value || !echartsLib) return
  chart?.dispose()
  builtDpr = effectiveDpr(host.value)
  chart = echartsLib.init(host.value, undefined, {
    devicePixelRatio: builtDpr,
  })
  chart.setOption(option.value)
}

onMounted(async () => {
  echartsLib = await import('echarts')
  if (disposed || !host.value) return
  readColors()
  mountChart()
  detachTheme = observeThemeChange(host.value, readColors)
  observer = new ResizeObserver(() => {
    if (!host.value || !chart) return
    const nextDpr = effectiveDpr(host.value)
    if (Math.abs(nextDpr - builtDpr) > builtDpr * DPR_REBUILD_RATIO) {
      mountChart()
      return
    }
    chart.resize()
  })
  observer.observe(host.value)
})

watch(option, (value) => chart?.setOption(value, { notMerge: true }))

onBeforeUnmount(() => {
  disposed = true
  detachTheme?.()
  observer?.disconnect()
  chart?.dispose()
  chart = null
})
</script>

<template>
  <div
    ref="host"
    :class="props.paper ? 'w-full' : 'h-64 w-full'"
    :style="style"
    role="img"
    :aria-label="node.title || '报告数据图表'"
  ></div>
</template>
