<script setup lang="ts">
/** @fileoverview 数据帧结果视图，展示来源、形状、列统计、样本行与截断提示。 */
import type { DtTableColumn } from '@dt/contracts'
import { DtCard, DtNotice, DtTable, DtTag } from '@dt/ui'
import { computed } from 'vue'

import { formatDateTime } from '@/utils/datetime'

import { grouped, niceNumber, percentText } from '../scripts/numbers'
import type { ColumnStat, FramePreview } from '../scripts/preview'

const props = withDefaults(
  defineProps<{
    preview: FramePreview
    /** 是否已在外部区域展示数据来源信息。 */
    hasProvenanceBar?: boolean | undefined
    /** 是否支持下载全量结果。 */
    hasFullExport?: boolean | undefined
  }>(),
  { hasProvenanceBar: false, hasFullExport: false },
)

// 列角色显示名称
const ROLE_LABELS: Record<string, string> = {
  target: '目标列',
  feature: '特征列',
  ignored: '不参与建模',
}

const provenance = computed(() => {
  const source = props.preview.provenance
  if (props.hasProvenanceBar || source.tableCodes.length === 0) return ''
  const since = formatDateTime(source.since, '最早')
  const until = formatDateTime(source.until, '此刻')
  return `台账 ${source.tableCodes.join('、')} · ${since} ~ ${until}`
})

// 列统计表头配置
const STAT_COLUMNS: readonly DtTableColumn[] = [
  { key: 'name', label: '列' },
  { key: 'dtype', label: '类型', width: '5rem' },
  { key: 'nullRatio', label: '空值率', width: '5rem', align: 'right' },
  { key: 'uniqueCount', label: '不同值', width: '5.5rem', align: 'right' },
  { key: 'min', label: '最小', width: '6.5rem', align: 'right' },
  { key: 'p50', label: '中位', width: '6.5rem', align: 'right' },
  { key: 'mean', label: '均值', width: '6.5rem', align: 'right' },
  { key: 'max', label: '最大', width: '6.5rem', align: 'right' },
]

const headColumns = computed<DtTableColumn[]>(() => [
  { key: 'index', label: props.preview.indexName || '#', width: '11rem' },
  ...props.preview.columns.map((column) => ({
    key: `value:${column.key}`,
    label: column.name || column.key,
  })),
])

/** 样本预览表行数据。 */
type HeadRow = { id: string } & Record<string, string>

const headRows = computed<HeadRow[]>(() =>
  props.preview.head.map((row, line) => {
    const cells: HeadRow = {
      id: String(line),
      index: formatDateTime(
        props.preview.indexHead[line] || null,
        String(line + 1),
      ),
    }
    props.preview.columns.forEach((column, at) => {
      cells[`value:${column.key}`] = display(row[at])
    })
    return cells
  }),
)

const statRows = computed(() =>
  props.preview.columns.map((column) => ({ ...column, id: column.key })),
)

const MAX_CELL_CHARS = 80 // 单元格预览最大字符数

const headMinWidth = computed(() =>
  headColumns.value.length >= 6 ? `${headColumns.value.length * 8}rem` : '100%',
)

/**
 * 判断单元格文本是否超过预览长度上限。
 * @param text 待检查文本
 */
function isClipped(text: string | undefined): boolean {
  return text !== undefined && [...text].length > MAX_CELL_CHARS
}

/**
 * 按预览长度上限截断单元格文本，缺失时返回占位符。
 * @param text 原始单元格文本
 */
function clipCell(text: string | undefined): string {
  if (text === undefined) return '—'
  const chars = [...text]
  return chars.length <= MAX_CELL_CHARS
    ? text
    : `${chars.slice(0, MAX_CELL_CHARS).join('')}…`
}

/**
 * 生成动态列对应的单元格插槽名。
 * @param key 列键名
 */
function cellSlot(key: string): `cell-${string}` {
  return `cell-${key}`
}

/**
 * 将单元格取值格式化为展示文案。
 * @param value 原始单元格取值
 */
function display(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return niceNumber(value)
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? '是' : '否'
  return JSON.stringify(value) ?? ''
}

/**
 * 读取并格式化列统计项的展示文本。
 * @param column 列统计信息
 * @param key 统计项键名
 */
function statOf(column: ColumnStat, key: string): string {
  if (key === 'nullRatio') return percentText(column.nullRatio * 100)
  if (key === 'uniqueCount') return grouped(column.uniqueCount)
  return niceNumber(
    { min: column.min, max: column.max, mean: column.mean, p50: column.p50 }[
      key
    ],
  )
}
</script>

<template>
  <div class="dt-ml-frame">
    <p v-if="provenance" class="dt-ml-frame__source">{{ provenance }}</p>
    <DtNotice
      v-if="props.preview.provenance.isTruncated"
      intent="warning"
      icon="alert-triangle"
    >
      取数已达行数上限，仅保留最新记录。更早的数据未参与本次计算，请提高「行数上限」或缩短查询时段。
    </DtNotice>
    <p class="dt-ml-frame__shape">
      {{ grouped(props.preview.rowCount) }} 行 × {{ props.preview.colCount }} 列
    </p>
    <DtNotice v-if="props.preview.isColsTruncated" intent="warning">
      列数超出展示上限，仅显示部分列。
    </DtNotice>
    <DtCard padding="none" class="overflow-hidden">
      <DtTable :columns="STAT_COLUMNS" :rows="statRows" min-width="44rem">
        <template #cell-name="{ row }">
          {{ row.name || row.key }}
          <span v-if="row.unit" class="dt-ml-frame__unit">{{ row.unit }}</span>
          <DtTag v-if="ROLE_LABELS[row.role]" intent="info" size="sm">
            {{ ROLE_LABELS[row.role] }}
          </DtTag>
          <DtTag v-if="row.coerceFailed > 0" intent="warning" size="sm">
            {{ grouped(row.coerceFailed) }} 格转型失败
          </DtTag>
        </template>
        <template #cell-dtype="{ row }">
          <code>{{ row.dtype }}</code>
        </template>
        <template #cell-nullRatio="{ row }">{{
          statOf(row, 'nullRatio')
        }}</template>
        <template #cell-uniqueCount="{ row }">{{
          statOf(row, 'uniqueCount')
        }}</template>
        <template #cell-min="{ row }">{{ statOf(row, 'min') }}</template>
        <template #cell-p50="{ row }">{{ statOf(row, 'p50') }}</template>
        <template #cell-mean="{ row }">{{ statOf(row, 'mean') }}</template>
        <template #cell-max="{ row }">{{ statOf(row, 'max') }}</template>
      </DtTable>
    </DtCard>
    <h4 class="dt-ml-frame__title">前 {{ headRows.length }} 行</h4>
    <DtCard padding="none" class="overflow-hidden">
      <DtTable
        :columns="headColumns"
        :rows="headRows"
        :min-width="headMinWidth"
      >
        <template
          v-for="column in headColumns"
          :key="column.key"
          #[cellSlot(column.key)]="{ row }"
        >
          <span
            class="dt-ml-frame__cell"
            :title="isClipped(row[column.key]) ? row[column.key] : undefined"
          >
            {{ clipCell(row[column.key]) }}
          </span>
        </template>
      </DtTable>
    </DtCard>
    <p v-if="props.preview.isRowsTruncated" class="dt-ml-frame__note">
      当前仅展示前几行。
      <template v-if="props.hasFullExport">
        已保留的全量结果可从下载入口获取。
      </template>
      <template v-else>
        本次运行未保留完整结果。如需下载，请启用「保留完整结果」后重新训练工作流。
      </template>
    </p>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-frame {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__source {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__shape {
    margin: 0;
    color: var(--text-secondary);
    font-family: var(--font-digit);
  }

  &__title {
    margin: 0;
    color: var(--text-title);
    font-size: var(--ctl-fs-sm);
  }

  &__unit {
    color: var(--text-disabled);
  }

  &__note {
    margin: 0;
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
