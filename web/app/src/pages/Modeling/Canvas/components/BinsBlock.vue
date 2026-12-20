<script setup lang="ts">
/**
 * @fileoverview 展示分布与空值率报告块，按数据特征呈现各列直方图与参考线，
 * 或以横条列表展示比率与分段构成，并附带汇总与上限提示。
 */
import { DtButton, DtTooltip } from '@dt/ui'
import { computed, ref } from 'vue'

import type {
  BarListItem,
  BarListMode,
  BarListRule,
  BarSegment,
} from '../scripts/barList'
import type {
  HistogramBin,
  HistogramMark,
  NormalCurve,
  OffAxisBar,
} from '../scripts/histogramGeometry'
import { grouped, niceNumber, percentText } from '../scripts/numbers'
import type { ReportBlock } from '../scripts/reportBlocks'
import { binsOf, recordOf } from '../scripts/reportBlocks'

import BarList from './BarList.vue'
import BlockNotes from './BlockNotes.vue'
import HistogramChart from './HistogramChart.vue'

const props = defineProps<{ block: ReportBlock }>()

const MAX_COLUMNS = 8 // 展示列数上限
const MAX_BINS = 40 // 单列分箱数上限
const FIRST_SHOWN = 2 // 默认展开展示列数
const RATIO_LOW = 0 // 比率区间下界
const RATIO_HIGH = 1 // 比率区间上界
const RATIO_BARS = 2 // 比率模式最大条目数

const INTENTS = ['danger', 'warning', 'info'] as const // 参考线语义白名单
/** 参考线语义档位类型。 */
type MarkIntent = (typeof INTENTS)[number]

/**
 * 规范化参考线语义档位，未知值回退为信息提示档。
 * @param text 待识别的语义文本
 */
function intentOf(text: string): MarkIntent {
  return INTENTS.find((one) => one === text) ?? 'info'
}

/**
 * 提取有限数值，非数值或无限值视为缺失。
 * @param value 待校验的原始值
 */
function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 分布数值范围上下界。 */
interface Range {
  low: number | null
  high: number | null
}

/**
 * 从报告数据中读取各列的数值范围。
 * @param payload 报告块载荷数据
 */
function rangesOf(payload: Record<string, unknown>): Range[] {
  const raw = payload['by_column']
  const items = Array.isArray(raw) ? raw : []
  return items.map((item) => {
    const one = recordOf(item)
    return { low: numberOf(one['low']), high: numberOf(one['high']) }
  })
}

/** 单列分布与比率视图数据结构。 */
interface ColumnView {
  id: string
  name: string
  values: number[]
  labels: string[]
  bins: HistogramBin[]
  marks: HistogramMark[]
  offAxis: OffAxisBar | null
  curve: NormalCurve | null
  range: Range
  note: string
}

/**
 * 根据频数、筛除计数与数值范围生成等宽直方图柱体。
 * @param counts 各区间频数列表
 * @param dropped 各区间被筛除数量列表
 * @param range 数值范围上下界
 */
function barsOf(
  counts: readonly number[],
  dropped: readonly number[],
  range: Range,
): HistogramBin[] {
  const { low, high } = range
  if (counts.length === 0 || low === null || high === null) return []
  const width = (high - low) / counts.length
  return counts.map((count, seat) => ({
    low: low + seat * width,
    high: low + (seat + 1) * width,
    count,
    dropped: dropped[seat] ?? 0,
  }))
}

/**
 * 将参考线列表格式化为说明文本。
 * @param marks 参考线列表
 */
function markText(marks: readonly HistogramMark[]): string {
  if (marks.length === 0) return ''
  const listed = marks
    .map(
      (mark) =>
        `${mark.label === '' ? '未命名' : mark.label}（${niceNumber(mark.at)}）`,
    )
    .join('、')
  return `；参考线 ${marks.length} 条：${listed}`
}

/**
 * 生成单列分布图的轴范围、分箱数与参考线说明。
 * @param counts 各区间频数列表
 * @param range 数值范围上下界
 * @param marks 参考线列表
 */
function noteOf(
  counts: readonly number[],
  range: Range,
  marks: readonly HistogramMark[],
): string {
  const { low, high } = range
  if (low === null || high === null) {
    return counts.length === 0
      ? '当前列暂无分布数据'
      : `已返回 ${grouped(counts.length)} 个区间的频数，但缺少数值范围，无法绘制分布图。`
  }
  const span = `横轴 ${niceNumber(low)} ~ ${niceNumber(high)}`
  if (counts.length === 0) return `${span}，暂无可展示的频数`
  const full =
    counts.length >= MAX_BINS ? `，已达到分箱数量上限（${MAX_BINS}）` : ''
  return `${span}，共 ${grouped(counts.length)} 个箱${markText(marks)}${full}`
}

const ranges = computed(() => rangesOf(props.block.payload))

const columns = computed<ColumnView[]>(() =>
  binsOf(props.block.payload).map((column, seat) => {
    const range = ranges.value[seat] ?? { low: null, high: null }
    const marks = column.marks.map((mark) => ({
      at: mark.at,
      label: mark.label,
      intent: intentOf(mark.intent),
    }))
    return {
      id: `${seat}:${column.key}`,
      name: column.key,
      values: column.bins,
      labels: column.labels,
      bins: barsOf(column.bins, column.dropped, range),
      marks,
      offAxis: column.offAxis,
      curve: column.curve,
      range,
      note: noteOf(column.bins, range, marks),
    }
  }),
)

const isOpen = ref(false)

const shown = computed(() =>
  isOpen.value ? columns.value : columns.value.slice(0, FIRST_SHOWN),
)

const restCount = computed(() =>
  Math.max(columns.value.length - FIRST_SHOWN, 0),
)

const moreText = computed(() =>
  isOpen.value
    ? '收起其余各列'
    : `展开另外 ${grouped(restCount.value)} 列的分布`,
)

const isRatio = computed(
  () =>
    columns.value.length > 0 &&
    columns.value.every(
      (column) =>
        column.range.low === RATIO_LOW &&
        column.range.high === RATIO_HIGH &&
        column.values.length <= RATIO_BARS,
    ),
)

const isParts = computed(
  () =>
    columns.value.length > 0 &&
    columns.value.every(
      (column) =>
        column.labels.length > 0 &&
        column.labels.length === column.values.length,
    ),
)

const ratioMode = computed<BarListMode>(() => {
  if (isParts.value) return 'stacked'
  return columns.value.some((column) => column.values.length > 1)
    ? 'pairs'
    : 'single'
})

/**
 * 将列的分段数值转换为横条分段项。
 * @param column 列视图数据
 */
function segmentsOf(column: ColumnView): BarSegment[] {
  return column.labels.map((label, seat) => ({
    label,
    value: column.values[seat] ?? null,
  }))
}

const ratioItems = computed<BarListItem[]>(() =>
  columns.value.map((column) =>
    isParts.value
      ? { name: column.name, segments: segmentsOf(column) }
      : {
          name: column.name,
          value: column.values[0] ?? null,
          before: column.values[0] ?? null,
          after: column.values[1] ?? null,
        },
  ),
)

/**
 * 计算单列的空值率数值。
 * @param column 列视图数据
 */
function ratioOf(column: ColumnView): number | null {
  if (!isParts.value) return column.values[0] ?? null
  return column.values.length === 0
    ? null
    : column.values.reduce((sum, one) => sum + one, 0)
}

const ratioRule = computed<BarListRule | null>(() => {
  for (const column of columns.value) {
    const [mark] = column.marks
    if (mark !== undefined) return { value: mark.at, label: mark.label }
  }
  return null
})

/** 比率最高的列及其数值记录。 */
interface RatioTop {
  column: ColumnView
  value: number
}

const ratioTop = computed<RatioTop | null>(() => {
  let best: RatioTop | null = null
  for (const column of columns.value) {
    const value = ratioOf(column)
    if (value === null) continue
    if (best === null || value > best.value) best = { column, value }
  }
  return best
})

/**
 * 将列的分段比率格式化为逐项文本。
 * @param column 列视图数据
 */
function partsText(column: ColumnView): string {
  return column.labels
    .map((label, seat) => {
      const value = column.values[seat]
      return `${label} ${percentText(value === undefined ? null : value * 100)}`
    })
    .join('、')
}

/**
 * 生成比率最高列的结论开头文本。
 * @param top 比率最高列记录
 */
function headOf(top: RatioTop): string {
  const name = `「${top.column.name}」的空值率最高`
  const whole = percentText(top.value * 100)
  if (isParts.value) return `${name}：${whole}，其中${partsText(top.column)}`
  if (ratioMode.value === 'pairs') {
    const after = top.column.values[1]
    const tail = percentText(after === undefined ? null : after * 100)
    return `${name}：${whole} → ${tail}`
  }
  return `${name}：${whole}`
}

const ratioNote = computed(() => {
  const top = ratioTop.value
  if (top === null) {
    return '当前步骤无数据行，无法计算各列的空值率。'
  }
  const head = headOf(top)
  const rule = ratioRule.value
  if (rule === null) return `${head}。`
  const over = columns.value.filter(
    (column) => (ratioOf(column) ?? -1) > rule.value,
  ).length
  const line = `${rule.label} ${percentText(rule.value * 100)}`
  return over === 0
    ? `${head}。${line}，无列超过上限。`
    : `${head}。${line}，${grouped(over)} 列超过上限。`
})

const summary = computed(() => {
  const count = columns.value.length
  if (count === 0) return '当前步骤暂无分布数据。'
  const drawn = isRatio.value ? count : shown.value.length
  const head = `共 ${grouped(count)} 列，已显示 ${grouped(drawn)} 列。`
  return count >= MAX_COLUMNS
    ? `${head}已达到 ${MAX_COLUMNS} 列的显示上限，部分列可能未显示。`
    : head
})
</script>

<template>
  <section class="dt-ml-bins">
    <p class="dt-ml-bins__title">{{ props.block.title }}</p>
    <template v-if="isRatio">
      <BarList
        :items="ratioItems"
        :mode="ratioMode"
        :threshold="ratioRule"
        empty-text="暂无可展示的空值率"
      />
      <p class="dt-ml-bins__note">{{ ratioNote }}</p>
    </template>
    <template v-else>
      <div class="dt-ml-bins__grid">
        <figure
          v-for="column in shown"
          :key="column.id"
          class="dt-ml-bins__cell"
        >
          <DtTooltip class="dt-ml-bins__name" :content="column.name">
            <span class="dt-ml-bins__label">{{ column.name }}</span>
          </DtTooltip>
          <HistogramChart
            :bins="column.bins"
            :marks="column.marks"
            :off-axis="column.offAxis"
            :curve="column.curve"
            dropped-label="已由当前步骤筛除"
          />
          <figcaption class="dt-ml-bins__note">{{ column.note }}</figcaption>
        </figure>
      </div>
      <DtButton
        v-if="restCount > 0"
        class="dt-ml-bins__toggle"
        variant="ghost"
        size="sm"
        @click="isOpen = !isOpen"
      >
        {{ moreText }}
      </DtButton>
    </template>
    <p class="dt-ml-bins__summary">{{ summary }}</p>
    <BlockNotes :payload="props.block.payload" />
  </section>
</template>

<style scoped lang="scss">
.dt-ml-bins {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(44rem, 100%), 44rem));
    gap: 0.75rem;
  }

  &__cell {
    margin: 0;
    --dt-ml-chart-max: 100%;
  }

  &__name {
    display: flex;
    max-width: 12rem;
    min-width: 0;
  }

  &__label {
    overflow: hidden;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-sm);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__note,
  &__summary {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__toggle {
    align-self: flex-start;
  }
}
</style>
