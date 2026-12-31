<script setup lang="ts">
/** @fileoverview 按服务组合汇总的评估指标表，支持点击行筛选折外预测。 */
import type { DtDataColumn } from '@dt/contracts'
import { DtDataView, DtTag } from '@dt/ui'

import type { SetMetricsRow } from '@/features/hvac/modelView'

// 组合指标表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'set', label: '组合', width: '14rem', card: 'title' },
  { key: 'count', label: '样本数', width: '10rem', align: 'right' },
  { key: 'r2', label: 'R²（全部样本）', width: '8rem', align: 'right' },
  { key: 'mse', label: 'MSE（全部样本）', width: '9rem', align: 'right' },
  { key: 'mae', label: 'MAE', width: '7rem', align: 'right' },
  { key: 'coverage', label: '区间覆盖率', width: '8rem', align: 'right' },
  { key: 'width', label: '区间宽度', width: '8rem', align: 'right' },
  { key: 'zeroHit', label: '判零率', width: '6rem', align: 'right' },
  { key: 'hotHit', label: '判出率', width: '6rem', align: 'right' },
  { key: 'reliability', label: '可靠性', width: '8rem' },
]

const props = defineProps<{
  rows: readonly SetMetricsRow[]
  /** 当前选中的组合键，空串表示全部。 */
  selected: string
}>()

const emit = defineEmits<{ select: [value: string] }>()

/**
 * 切换指定组合的选中筛选状态。
 * @param key 目标组合键
 */
function toggle(key: string): void {
  emit('select', props.selected === key ? '' : key)
}
</script>

<template>
  <DtDataView
    view="table"
    :columns="COLUMNS"
    :rows="props.rows"
    :loading="false"
    :error="null"
    :layout="{
      toggle: false,
      minWidth: '60rem',
      fill: false,
      fixedLayout: true,
    }"
    :empty="{ title: '没有配置服务组合' }"
  >
    <template #cell-set="{ row }">
      <button
        type="button"
        class="w-full truncate rounded-sm px-1 text-left font-mono text-xs"
        :class="[
          { 'opacity-50': !row.hasSamples },
          row.set === props.selected
            ? 'bg-accent-primary/10 text-accent-primary'
            : '',
        ]"
        :disabled="!row.hasSamples"
        :aria-current="row.set === props.selected ? 'true' : undefined"
        :title="row.hasSamples ? undefined : '当前组合暂无可用事件'"
        @click="toggle(row.set)"
      >
        {{ row.set }}
      </button>
    </template>
    <template #cell-count="{ row }">{{ row.count }}</template>
    <template #cell-r2="{ row }">
      <span :class="row.r2Class">{{ row.r2 }}</span>
    </template>
    <template #cell-mse="{ row }">{{ row.mse }}</template>
    <template #cell-mae="{ row }">{{ row.mae }}</template>
    <template #cell-coverage="{ row }">{{ row.coverage }}</template>
    <template #cell-width="{ row }">{{ row.width }}</template>
    <template #cell-zeroHit="{ row }">{{ row.zeroHit }}</template>
    <template #cell-hotHit="{ row }">{{ row.hotHit }}</template>
    <template #cell-reliability="{ row }">
      <DtTag size="sm" :intent="row.reliabilityIntent">
        {{ row.reliabilityLabel }}
      </DtTag>
    </template>
  </DtDataView>
</template>
