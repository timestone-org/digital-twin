<script setup lang="ts">
/**
 * @fileoverview 图表族公共外壳组件，统一提供标题栏、空态与加载失败提示、读屏摘要以及主题接线。
 */
import type { InteractionEvent } from '@dt/contracts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { readText, readTrimmedText } from '../config'
import ModulePanel from '../ModulePanel.vue'
import type { ChartBuild } from './chartKit'
import { readChartThemeFromStyle, type ChartTheme } from './theme'
import { useEChart, type UseEChartOptions } from './useEChart'

/** 图元点击联动配置。 */
interface ChartClickBinding {
  /** 上抛的联动事件回调。 */
  emit: (event: InteractionEvent) => void
  /** 点击值提取函数；未提供时使用默认口径。 */
  readValue?: (params: unknown) => string
}

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  build: ChartBuild
  isEmpty?: boolean
  emptyText?: string
  itemClick?: ChartClickBinding
  partialMerge?: string[]
  valuesDeep?: boolean
  watchValues?: () => unknown
  ariaSummary?: string
}>()

defineSlots<{ notice?: () => unknown }>()

const rootRef = ref<HTMLDivElement | null>(null)
const chartRef = ref<HTMLDivElement | null>(null)

const title = computed(() => readText(props.config.title))

const reducedMotion = ref(false)
let motionQuery: MediaQueryList | undefined

/** 同步系统减少动态偏好状态。 */
function updateMotion(): void {
  reducedMotion.value = motionQuery?.matches ?? false
}

onMounted(() => {
  motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  updateMotion()
  motionQuery.addEventListener('change', updateMotion)
})
onBeforeUnmount(() => motionQuery?.removeEventListener('change', updateMotion))

/** 图表画布的读屏无障碍属性；无摘要时为空对象。 */
const ariaAttrs = computed<Record<string, string>>(() => {
  const summary = readTrimmedText(props.ariaSummary)
  return summary ? { role: 'img', 'aria-label': summary } : {}
})

let cachedTheme: ChartTheme | null = null
let cachedFontFamily = ''

/**
 * 构建包含全局字体与动效设置的图表配置。
 * @param full 是否执行全量重建
 */
function buildOption(full: boolean) {
  let style: CSSStyleDeclaration | null = null
  /** 按需读取并复用当前构建周期的计算样式对象。 */
  const readStyle = (): CSSStyleDeclaration | null => {
    if (
      style === null &&
      typeof window !== 'undefined' &&
      typeof document !== 'undefined'
    ) {
      style = window.getComputedStyle(rootRef.value ?? document.documentElement)
    }
    return style
  }
  /**
   * 解析图表容器作用域内的 CSS 变量值。
   * @param name CSS 变量名
   */
  const resolve = (name: string): string =>
    readStyle()?.getPropertyValue(name).trim() ?? ''
  if (full || cachedTheme === null) {
    cachedTheme = readChartThemeFromStyle(readStyle())
    cachedFontFamily = resolve('--font-sans')
  }
  const theme = cachedTheme
  const option = props.build(theme, resolve, full)
  return {
    ...(cachedFontFamily
      ? { textStyle: { fontFamily: cachedFontFamily } }
      : {}),
    ...option,
    ...(theme.cockpit && reducedMotion.value ? { animation: false } : {}),
  }
}

/** 组装图表挂载选项。 */
function chartOptions(): UseEChartOptions {
  return {
    rootRef,
    chartRef,
    onItemClick: props.itemClick?.emit,
    itemValueOf: props.itemClick?.readValue,
    partialMerge: props.partialMerge,
    valuesDeep: props.valuesDeep,
    build: buildOption,
    watchConfig: () => [props.config, reducedMotion.value],
    watchValues: () => (props.watchValues ? props.watchValues() : props.values),
    isEmpty: () => props.isEmpty === true,
  }
}

const { hasLoadError } = useEChart(chartOptions())
</script>

<template>
  <div ref="rootRef" class="dt-chart">
    <ModulePanel :title="title">
      <div class="dt-chart__body">
        <div ref="chartRef" class="dt-chart__canvas" v-bind="ariaAttrs" />
        <slot name="notice" />
        <p
          v-if="hasLoadError"
          class="dt-chart__empty dt-chart__error"
          role="status"
        >
          图表加载失败，请刷新页面重试
        </p>
        <p v-else-if="isEmpty" class="dt-chart__empty">
          {{ emptyText ?? '暂无数据' }}
        </p>
      </div>
    </ModulePanel>
  </div>
</template>

<style scoped lang="scss">
.dt-chart {
  width: 100%;
  height: 100%;
}

.dt-chart__body {
  position: relative;
  height: 100%;
  padding: 4px 6px 6px;
}

.dt-chart__canvas {
  width: 100%;
  height: 100%;
}

.dt-chart__empty {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  color: var(--text-disabled);
  font-size: 13px;
  inset: 0;
  pointer-events: none;
}
.dt-chart__error {
  color: var(--state-danger);
}
</style>
