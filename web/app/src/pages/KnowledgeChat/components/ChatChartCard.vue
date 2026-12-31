<script setup lang="ts">
/**
 * @fileoverview 对话时间线上的数据分析图表卡片，支持主题切换、PNG 导出与数据明细表切换。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type * as EChartsModule from 'echarts'
import type { ECharts, EChartsOption } from 'echarts'
import type { DtTableColumn } from '@dt/contracts'
import { observeThemeChange, readToken } from '@dt/tokens'
import { DtButton, DtCard, DtIcon, DtTable } from '@dt/ui'
import {
  buildChatChartOption,
  type ChatChartTheme,
} from '@/features/knowledgeChat/chatChartOption'
import type { ChartArtifact } from '@/features/knowledgeChat/visualTools'

const props = defineProps<{
  chart: ChartArtifact
}>()

const host = ref<HTMLElement | null>(null)
const showTable = ref(false)
const theme = ref<ChatChartTheme>({
  text: '',
  muted: '',
  grid: '',
  surface: '',
  seriesPalette: [],
})

let echartsLib: typeof EChartsModule | null = null
let instance: ECharts | null = null
let resizeObserver: ResizeObserver | null = null
let detachTheme: (() => void) | null = null
let isDisposed = false

/** 读取当前主题变量并更新图表渲染配色状态。 */
function readTheme(): void {
  const el = host.value ?? document.documentElement
  const fallback = getComputedStyle(el).color
  const accent = readToken('--accent-primary', fallback, el)
  const secondary = readToken('--accent-secondary', accent, el)
  const success = readToken('--state-success', accent, el)
  const warning = readToken('--state-warning', accent, el)
  const danger = readToken('--state-danger', accent, el)
  const info = readToken('--state-info', accent, el)
  theme.value = {
    text: readToken('--text-primary', fallback, el),
    muted: readToken('--text-secondary', fallback, el),
    grid: readToken('--border-subtle', fallback, el),
    surface: readToken('--surface-panel', fallback, el),
    seriesPalette: [accent, secondary, success, warning, danger, info],
  }
}

const option = computed<EChartsOption>(() =>
  buildChatChartOption(props.chart, theme.value),
)

/** 数据明细表格的单行展示数据结构。 */
interface TableRow extends Record<string, string> {
  id: string
  category: string
}

const tableColumns = computed<DtTableColumn[]>(() => [
  { key: 'category', label: '类目 / 时间' },
  ...props.chart.series.map((one, index) => ({
    key: `s_${index}`,
    label: one.unit ? `${one.name} (${one.unit})` : one.name,
    align: 'right' as const,
  })),
])

const tableRows = computed<TableRow[]>(() =>
  props.chart.categories.map((category, rowIndex) => {
    const row: TableRow = { id: `${rowIndex}-${category}`, category }
    props.chart.series.forEach((one, colIndex) => {
      const value = one.values[rowIndex]
      row[`s_${colIndex}`] =
        value === null || value === undefined ? '—' : String(value)
    })
    return row
  }),
)

/** 初始化图表实例并应用当前图表配置。 */
function mountChart(): void {
  if (isDisposed || host.value === null || echartsLib === null) return
  instance?.dispose()
  instance = echartsLib.init(host.value)
  instance.setOption(option.value)
}

/** 将当前图表导出为本地 PNG 图片文件。 */
function downloadPng(): void {
  if (instance === null) return
  const dataUrl = instance.getDataURL({
    type: 'png',
    pixelRatio: 2,
    ...(theme.value.surface ? { backgroundColor: theme.value.surface } : {}),
  })
  const anchor = document.createElement('a')
  anchor.href = dataUrl
  anchor.download = `${props.chart.title.replace(/[\\/:*?"<>|]/g, '_') || 'chart'}.png`
  anchor.click()
}

watch(option, (nextOption) => {
  instance?.setOption(nextOption, { notMerge: true })
})

watch(showTable, async (asTable) => {
  if (!asTable) {
    await nextTick()
    if (!isDisposed) instance?.resize()
  }
})

onMounted(async () => {
  echartsLib = await import('echarts')
  if (isDisposed || host.value === null) return
  readTheme()
  mountChart()
  detachTheme = observeThemeChange(host.value, readTheme)
  resizeObserver = new ResizeObserver(() => {
    if (!isDisposed) instance?.resize()
  })
  resizeObserver.observe(host.value)
})

onBeforeUnmount(() => {
  isDisposed = true
  detachTheme?.()
  resizeObserver?.disconnect()
  instance?.dispose()
  instance = null
})
</script>

<template>
  <li class="chat-chart-card" data-test="chat-chart-card">
    <DtCard padding="none" class="chat-chart-card__shell">
      <header class="chat-chart-card__bar">
        <span class="chat-chart-card__title" :title="chart.title">
          <DtIcon name="chart-mixed" :size="14" />
          <span>{{ chart.title }}</span>
        </span>
        <div class="chat-chart-card__actions">
          <DtButton
            variant="ghost"
            intent="neutral"
            size="xs"
            icon="table"
            :aria-label="showTable ? '查看图表' : '查看数据表'"
            :title="showTable ? '返回图表' : '查看数据明细'"
            @click="showTable = !showTable"
          />
          <DtButton
            v-if="!showTable"
            variant="ghost"
            intent="neutral"
            size="xs"
            icon="download"
            aria-label="导出图表 PNG"
            title="导出 PNG"
            @click="downloadPng"
          />
        </div>
      </header>

      <div v-show="!showTable" class="chat-chart-card__canvas-wrap">
        <div
          ref="host"
          class="chat-chart-card__canvas"
          role="img"
          :aria-label="chart.title"
        />
      </div>

      <div v-if="showTable" class="chat-chart-card__table">
        <DtTable :columns="tableColumns" :rows="tableRows" min-width="24rem">
          <template #cell-category="{ row }">
            <span>{{ row.category }}</span>
          </template>
          <template
            v-for="column in tableColumns.slice(1)"
            :key="column.key"
            #[`cell-${column.key}`]="{ row }"
          >
            <span class="chat-chart-card__num">{{ row[column.key] }}</span>
          </template>
        </DtTable>
      </div>
    </DtCard>
  </li>
</template>

<style scoped lang="scss">
.chat-chart-card {
  width: 100%;
  min-width: 0;
  list-style: none;
}

.chat-chart-card__shell {
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.chat-chart-card__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.4375rem 0.75rem;
  border-bottom: 1px solid var(--border-subtle);
  background: rgba(var(--neutral-fg-rgb), 0.025);
}

.chat-chart-card__title {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  color: var(--text-title);
  font-size: var(--font-size-compact);
  font-weight: 600;

  > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.chat-chart-card__actions {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
}

.chat-chart-card__canvas-wrap {
  padding: 0.5rem 0.75rem 0.75rem;
}

.chat-chart-card__canvas {
  width: 100%;
  height: 18rem;
}

.chat-chart-card__table {
  max-height: 18rem;
  overflow: auto;
  padding: 0.5rem;
}

.chat-chart-card__num {
  font-variant-numeric: tabular-nums;
}
</style>
