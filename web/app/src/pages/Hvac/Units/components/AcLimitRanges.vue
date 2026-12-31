<script setup lang="ts">
/** @fileoverview 一季的温湿度上下限表单。 */
import { DtInput } from '@dt/ui'
import type { LimitRow } from '../scripts/acLimitForm'

const props = defineProps<{ rows: readonly LimitRow[]; season: string }>()
const emit = defineEmits<{ 'update:rows': [value: LimitRow[]] }>()

/**
 * 更新指定指标的上下限输入值。
 * @param metric 指标标识
 * @param side 待更新的边界侧
 * @param value 新的输入值
 */
function update(metric: string, side: 'lower' | 'upper', value: string): void {
  emit(
    'update:rows',
    props.rows.map((row) =>
      row.metric === metric ? { ...row, [side]: value } : row,
    ),
  )
}
</script>

<template>
  <div
    v-for="row in rows"
    :key="row.metric"
    class="grid grid-cols-[minmax(8rem,1fr)_minmax(0,1fr)_minmax(0,1fr)] items-end gap-3"
  >
    <span
      class="flex min-h-8 items-center text-xs font-medium text-text-primary"
      >{{ row.name }}（{{ row.unit }}）</span
    >
    <DtInput
      :model-value="row.lower"
      class="min-w-0"
      size="sm"
      inputmode="decimal"
      label="下限"
      :aria-label="`${season}${row.name}下限（${row.unit}）`"
      placeholder="不限"
      @update:model-value="update(row.metric, 'lower', $event)"
    />
    <DtInput
      :model-value="row.upper"
      class="min-w-0"
      size="sm"
      inputmode="decimal"
      label="上限"
      :aria-label="`${season}${row.name}上限（${row.unit}）`"
      placeholder="不限"
      @update:model-value="update(row.metric, 'upper', $event)"
    />
  </div>
</template>
