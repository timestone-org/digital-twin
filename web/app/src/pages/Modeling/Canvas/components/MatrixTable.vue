<script setup lang="ts">
/** @fileoverview 混淆矩阵视图，展示分类热力格、每类召回率与精确率、支持度、预测数及总准确率。 */
import type { DtTableColumn } from '@dt/contracts'
import { DtEmpty, DtTable, DtTooltip } from '@dt/ui'
import { computed, type CSSProperties } from 'vue'

import {
  buildMatrixStats,
  MAX_MATRIX_CLASSES,
  type ClassStat,
  type MatrixCell,
} from '../scripts/matrixStats'
import {
  alphaOf,
  boardWidthRem,
  hintOf,
  rate,
  CLASS_WIDTH,
  DEEP_ALPHA,
  RECALL_WIDTH,
  SUPPORT_WIDTH,
  TRUTH_WIDTH,
} from '../scripts/matrixPaint'
import { grouped } from '../scripts/numbers'

const props = withDefaults(
  defineProps<{
    labels: readonly string[]
    matrix: readonly (readonly (number | null)[])[]
    caption?: string
    maxClasses?: number
    emptyText?: string
  }>(),
  {
    caption: '',
    maxClasses: MAX_MATRIX_CLASSES,
    emptyText: '暂无混淆矩阵数据',
  },
)

const TRUTH_KEY = 'truth' // 实际类别列键名
const RECALL_KEY = 'recall' // 召回率列键名
const SUPPORT_KEY = 'support' // 支持度列键名
/** 混淆矩阵单元格分类。 */
type CellKind = 'hit' | 'miss' | 'edge'

/** 混淆矩阵单个单元格展示模型。 */
interface CellView {
  readonly kind: CellKind
  readonly text: string
  readonly hint: string
  readonly isDeep: boolean
  readonly isStriped: boolean
  readonly paint: CSSProperties | undefined
}

/** 混淆矩阵表格行数据。 */
interface MatrixRow {
  readonly id: string
  readonly name: string
  readonly hint: string
  readonly cells: Readonly<Record<string, CellView>>
}

/** 混淆矩阵表格列配置。 */
interface MatrixColumn extends DtTableColumn {
  readonly slot: string
}

// 空单元格默认视图
const BLANK: CellView = {
  kind: 'edge',
  text: '',
  hint: '',
  isDeep: false,
  isStriped: false,
  paint: undefined,
}

const stats = computed(() => buildMatrixStats(props.labels, props.matrix))

/**
 * 构造分类热力单元格的展示数据。
 * @param cell 矩阵单元格统计数据
 * @param truth 实际类别名称
 * @param guess 预测类别名称
 */
function heatCell(cell: MatrixCell, truth: string, guess: string): CellView {
  const alpha = alphaOf(cell.heat, cell.isHit)
  return {
    kind: cell.isHit ? 'hit' : 'miss',
    text: grouped(cell.count),
    hint: hintOf(cell, truth, guess),
    isDeep: cell.isHit && alpha > DEEP_ALPHA,
    isStriped: !cell.isHit && cell.count > 0,
    paint: alpha > 0 ? { '--cell-alpha': String(alpha) } : undefined,
  }
}

/**
 * 构造汇总边栏单元格的展示数据。
 * @param text 展示文本
 * @param hint 悬停说明文本
 */
function edgeCell(text: string, hint: string): CellView {
  return { ...BLANK, text, hint }
}

/**
 * 构造单行分类热力单元格映射。
 * @param row 当前行的单元格统计列表
 * @param truth 当前行对应的实际类别名称
 * @param labels 全部类别名称列表
 */
function heatCells(
  row: readonly MatrixCell[],
  truth: string,
  labels: readonly string[],
): Record<string, CellView> {
  const cells: Record<string, CellView> = {}
  for (const [column, cell] of row.entries()) {
    cells[`p${column}`] = heatCell(cell, truth, labels[column] ?? '')
  }
  return cells
}

/**
 * 构造单个实际类别的矩阵行。
 * @param stat 当前类别统计信息
 * @param index 类别行索引
 * @param row 当前行的单元格统计列表
 * @param labels 全部类别名称列表
 */
function classRow(
  stat: ClassStat,
  index: number,
  row: readonly MatrixCell[],
  labels: readonly string[],
): MatrixRow {
  return {
    id: `truth-${index}`,
    name: stat.label,
    hint: `实际类别为「${stat.label}」的样本`,
    cells: {
      ...heatCells(row, stat.label, labels),
      [RECALL_KEY]: edgeCell(
        rate(stat.recall),
        `召回率 = 正确识别的 ${grouped(stat.hit)} 个样本 ÷ 该类实际样本数 ${grouped(stat.support)}`,
      ),
      [SUPPORT_KEY]: edgeCell(
        grouped(stat.support),
        `该类别的实际样本数，占全部样本的 ${rate(stat.actualShare)}`,
      ),
    },
  }
}

/**
 * 构造各类别精确率与总体准确率汇总行。
 * @param classes 各类别统计信息列表
 * @param accuracy 总体准确率
 */
function precisionRow(
  classes: readonly ClassStat[],
  accuracy: number | null,
): MatrixRow {
  const cells: Record<string, CellView> = {}
  for (const [column, stat] of classes.entries()) {
    cells[`p${column}`] = edgeCell(
      rate(stat.precision),
      `精确率 = 正确识别的 ${grouped(stat.hit)} 个样本 ÷ 预测为「${stat.label}」的样本数 ${grouped(stat.predicted)}`,
    )
  }
  cells[RECALL_KEY] = edgeCell(rate(accuracy), '准确率 = 对角线之和 ÷ 总行数')
  return {
    id: 'precision',
    name: '精确率',
    hint: '预测为该类别的样本中，实际属于该类别的比例。',
    cells,
  }
}

/**
 * 构造各类别预测样本数与总样本数汇总行。
 * @param classes 各类别统计信息列表
 * @param total 总样本数
 */
function predictedRow(classes: readonly ClassStat[], total: number): MatrixRow {
  const cells: Record<string, CellView> = {}
  for (const [column, stat] of classes.entries()) {
    cells[`p${column}`] = edgeCell(
      grouped(stat.predicted),
      `预测为「${stat.label}」的样本数，占全部样本的 ${rate(stat.predictedShare)}`,
    )
  }
  cells[SUPPORT_KEY] = edgeCell(grouped(total), '总行数')
  return {
    id: 'predicted',
    name: '预测样本数',
    hint: '预测为该类别的样本总数',
    cells,
  }
}

const columns = computed<MatrixColumn[]>(() => [
  {
    key: TRUTH_KEY,
    label: '实际＼预测',
    width: `${TRUTH_WIDTH}rem`,
    align: 'left',
    slot: `cell-${TRUTH_KEY}`,
  },
  ...stats.value.labels.map((label, index) => ({
    key: `p${index}`,
    label,
    width: `${CLASS_WIDTH}rem`,
    align: 'center' as const,
    slot: `cell-p${index}`,
  })),
  {
    key: RECALL_KEY,
    label: '召回率',
    width: `${RECALL_WIDTH}rem`,
    align: 'right',
    slot: `cell-${RECALL_KEY}`,
  },
  {
    key: SUPPORT_KEY,
    label: '支持度',
    width: `${SUPPORT_WIDTH}rem`,
    align: 'right',
    slot: `cell-${SUPPORT_KEY}`,
  },
])

const boardStyle = computed<CSSProperties>(() => ({
  '--matrix-width': `${boardWidthRem(stats.value.labels.length)}rem`,
}))

const rows = computed<MatrixRow[]>(() => {
  const { classes, cells, labels, accuracy, total } = stats.value
  return [
    ...classes.map((stat, index) =>
      classRow(stat, index, cells[index] ?? [], labels),
    ),
    precisionRow(classes, accuracy),
    predictedRow(classes, total),
  ]
})

const isOverflow = computed(() => stats.value.labels.length > props.maxClasses)
const isEmpty = computed(() => stats.value.labels.length === 0)
const hasGrid = computed(
  () => stats.value.issue === '' && !isEmpty.value && !isOverflow.value,
)

const overflowText = computed(
  () =>
    `类别数为 ${stats.value.labels.length}，超过 ${props.maxClasses} 类的显示上限，无法绘制混淆矩阵。`,
)

const missKey = computed(() => {
  const { missPeak } = stats.value
  if (missPeak === 0) return '本次分类无误。斜纹用于标识误分类样本。'
  return `斜纹表示误分类，颜色越深表示误分类样本越多。单个单元格最多为 ${grouped(missPeak)} 个样本。`
})

const summary = computed(() => {
  const { total, correct, accuracy } = stats.value
  if (total === 0) return '测试集为空，准确率无定义。'
  return `共 ${grouped(total)} 个样本，正确分类 ${grouped(correct)} 个，准确率 ${rate(accuracy)}`
})

/**
 * 读取指定行与列对应的单元格展示数据，缺失时返回默认空单元格。
 * @param row 矩阵行数据
 * @param key 列键名
 */
function cellOf(row: MatrixRow, key: string): CellView {
  return row.cells[key] ?? BLANK
}
</script>

<template>
  <div class="dt-ml-matrix">
    <p v-if="stats.issue !== ''" class="dt-ml-matrix__note">
      {{ stats.issue }}
    </p>
    <DtEmpty v-else-if="isEmpty" size="inline" :title="emptyText" />
    <p v-else-if="isOverflow" class="dt-ml-matrix__note">{{ overflowText }}</p>
    <ul v-if="hasGrid" class="dt-ml-matrix__keys">
      <li>
        <span
          class="dt-ml-matrix__swatch dt-ml-matrix__swatch--hit"
        />对角线上的粗体数字表示分类正确的样本数，颜色越深表示该类别的召回率越高。
      </li>
      <li>
        <span class="dt-ml-matrix__swatch dt-ml-matrix__swatch--miss" />{{
          missKey
        }}
      </li>
    </ul>
    <DtTable
      v-if="hasGrid"
      class="dt-ml-matrix__board"
      :style="boardStyle"
      :columns="columns"
      :rows="rows"
      min-width="0"
      fixed-layout
    >
      <template
        v-for="column in columns"
        :key="column.key"
        #[column.slot]="{ row }: { row: MatrixRow }"
      >
        <DtTooltip
          v-if="column.key === TRUTH_KEY"
          class="dt-ml-matrix__name"
          :content="row.hint"
        >
          <span class="dt-ml-matrix__text">{{ row.name }}</span>
        </DtTooltip>
        <span
          v-else
          class="dt-ml-matrix__cell"
          :class="[
            `dt-ml-matrix__cell--${cellOf(row, column.key).kind}`,
            {
              'is-deep': cellOf(row, column.key).isDeep,
              'is-striped': cellOf(row, column.key).isStriped,
            },
          ]"
          :style="cellOf(row, column.key).paint"
          :title="cellOf(row, column.key).hint"
          >{{ cellOf(row, column.key).text }}</span
        >
      </template>
    </DtTable>
    <p v-if="stats.issue === '' && !isEmpty" class="dt-ml-matrix__sum">
      {{ summary }}
    </p>
    <p v-if="caption !== '' || $slots.caption" class="dt-ml-matrix__caption">
      <slot name="caption">{{ caption }}</slot>
    </p>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-matrix {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  font-size: var(--ctl-hint-fs-sm);

  &__keys {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin: 0;
    padding: 0;
    list-style: none;
    color: var(--text-secondary);
  }

  &__swatch {
    display: inline-block;
    width: 0.75rem;
    height: 0.55rem;
    margin-right: 0.25rem;
    border-radius: var(--radius-sm);
    vertical-align: -1px;
  }

  &__swatch--hit {
    background-color: rgba(var(--state-success-rgb), 0.6);
  }

  &__swatch--miss {
    background-color: rgba(var(--state-danger-rgb), 0.5);
    background-image: repeating-linear-gradient(
      45deg,
      rgba(var(--neutral-fg-rgb), 0.45) 0 1px,
      transparent 1px 4px
    );
  }

  &__board {
    width: fit-content;
    max-width: 100%;
    overflow: hidden;
    border: 1px solid var(--card-border);
    border-radius: var(--card-radius);
    background: var(--surface-base);
  }

  &__board :deep(table.dt-table) {
    width: var(--matrix-width);
  }

  &__board :deep(.dt-table td) {
    height: 1px;
    padding: 0;
    border-bottom: 0;
  }

  &__board :deep(.dt-table th) {
    padding: 6px;
    background: var(--surface-panel);
  }

  &__cell {
    display: block;
    box-sizing: border-box;
    height: 100%;
    padding: 0.4rem 0.35rem;
    box-shadow:
      inset -1px 0 0 rgba(var(--neutral-fg-rgb), 0.35),
      inset 0 -1px 0 rgba(var(--neutral-fg-rgb), 0.35);
    color: var(--text-secondary);
    font-family: var(--font-digit);
    text-overflow: ellipsis;
    white-space: nowrap;
    overflow: hidden;
  }

  &__cell--edge {
    background-color: rgba(var(--text-title-rgb), 0.1);
    color: var(--text-title);
  }

  &__cell--hit,
  &__cell--miss {
    background-color: color-mix(
      in oklab,
      var(--cell-hue) calc(var(--cell-alpha, 0) * 100%),
      var(--surface-raised)
    );
  }

  &__cell--hit {
    --cell-hue: var(--state-success);

    color: var(--text-title);
    font-weight: 600;
  }

  &__cell--miss {
    --cell-hue: var(--state-danger);

    color: var(--text-primary);
  }

  &__cell.is-striped {
    background-image: repeating-linear-gradient(
      45deg,
      rgba(var(--neutral-fg-rgb), 0.38) 0 1px,
      transparent 1px 5px
    );
  }

  &__cell.is-deep {
    color: var(--text-on-emphasis);
  }

  &__name {
    max-width: 8rem;
    min-width: 0;
    padding: 0.4rem 0.5rem;
  }

  &__text {
    overflow: hidden;
    min-width: 0;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__note,
  &__sum,
  &__caption {
    margin: 0;
  }

  &__note {
    color: var(--state-warning-on-surface);
  }

  &__sum {
    color: var(--text-title);
  }

  &__caption {
    color: var(--text-secondary);
  }
}
</style>
