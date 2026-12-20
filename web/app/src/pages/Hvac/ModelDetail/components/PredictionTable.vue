<script setup lang="ts">
/** @fileoverview 折外预测逐条对比明细表。 */
import type { DtDataColumn, ModelPrediction } from '@dt/contracts'
import { DtDataView, type DtPaginationState } from '@dt/ui'

import { formatDateTime } from '@/utils/datetime'
import { formatSet, isCovered, signedError } from '@/features/hvac/modelView'

// 明细表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'started', label: '起始时刻', width: '12rem', card: 'title' },
  { key: 'set', label: '组合', width: '12rem', card: 'meta' },
  { key: 'fold', label: '折', width: '4rem', align: 'right' },
  { key: 'actual', label: '实际', width: '7rem', align: 'right' },
  { key: 'p50', label: '预测 p50', width: '8rem', align: 'right' },
  { key: 'interval', label: '80% 区间', width: '10rem', align: 'right' },
  { key: 'error', label: '误差', width: '7rem', align: 'right' },
]

/** 明细表展示行数据。 */
interface Row {
  id: string
  started: string
  set: string
  fold: number
  actual: string
  p50: string
  interval: string
  error: string
  /** 预测区间是否未覆盖实际值。 */
  isMissed: boolean
}

const props = defineProps<{
  rows: readonly ModelPrediction[]
  loading: boolean
  error: string | null
  pager: DtPaginationState
}>()

const emit = defineEmits<{
  'update:page': [page: number]
  'update:size': [size: number]
  retry: []
}>()

/**
 * 将折外预测记录转换为表格展示行。
 * @param items 折外预测记录列表
 */
function toRows(items: readonly ModelPrediction[]): Row[] {
  return items.map((item) => ({
    id: item.started_at,
    started: formatDateTime(item.started_at),
    set: formatSet(item.running_set),
    fold: item.fold,
    actual: `${item.actual_minutes} 分钟`,
    p50: item.p50.toFixed(1),
    interval: `${item.p10.toFixed(1)} – ${item.p90.toFixed(1)}`,
    error: signedError(item).toFixed(1),
    isMissed: !isCovered(item),
  }))
}
</script>

<template>
  <DtDataView
    class="min-w-0 flex-1"
    view="table"
    :columns="COLUMNS"
    :rows="toRows(props.rows)"
    :loading="props.loading"
    :error="props.error"
    :layout="{
      toggle: false,
      minWidth: '60rem',
      fill: false,
      fixedLayout: true,
    }"
    :pagination="props.pager"
    :empty="{
      title: '暂无折外预测',
      hint: '训练完成后，可逐条核对每次开机的预测时长与实际达标时长。',
    }"
    @update:page="emit('update:page', $event)"
    @update:size="emit('update:size', $event)"
    @retry="emit('retry')"
  >
    <template #cell-started="{ row }">{{ row.started }}</template>
    <template #cell-fold="{ row }">{{ row.fold }}</template>
    <template #cell-actual="{ row }">{{ row.actual }}</template>
    <template #cell-p50="{ row }">{{ row.p50 }}</template>
    <template #cell-error="{ row }">{{ row.error }}</template>
    <template #cell-set="{ row }">
      <span class="font-mono text-xs">{{ row.set }}</span>
    </template>
    <template #cell-interval="{ row }">
      <span :class="row.isMissed ? 'text-state-warning' : ''">
        {{ row.interval }}
      </span>
    </template>
  </DtDataView>
</template>
