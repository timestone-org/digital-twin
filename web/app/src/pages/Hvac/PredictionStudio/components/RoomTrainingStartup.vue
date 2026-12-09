<script setup lang="ts">
/** @fileoverview 按服务组合核对全部开机及非零时长事件的折外预测误差。 */
import { computed, ref } from 'vue'
import type { AcModel, DtTableColumn, ModelMetrics } from '@dt/contracts'
import { DtSelect, DtTable } from '@dt/ui'
import { formatMinutes, formatR2 } from '@/features/hvac/modelView'
import { formatDay, formatMinuteStamp } from '@/utils/datetime'

const props = defineProps<{ model: AcModel; metrics: ModelMetrics }>()
const COLUMNS: readonly DtTableColumn[] = [
  { key: 'label', label: '评估事件' },
  { key: 'count', label: '样本数', align: 'right' },
  { key: 'r2', label: 'R²', align: 'right' },
  { key: 'mse', label: 'MSE（分钟²）', align: 'right' },
  { key: 'mae', label: 'MAE（分钟）', align: 'right' },
]
const scope = ref('')
const scopes = computed(() => [
  { value: '', label: '全部组合' },
  ...Object.keys(props.metrics.by_set)
    .sort()
    .map((key) => ({ value: key, label: key })),
])
const block = computed(() =>
  scope.value ? props.metrics.by_set[scope.value] : props.metrics.overall,
)
const cohorts = computed(() => [
  {
    id: 'all',
    label: '全部开机',
    stats: block.value,
    count: block.value?.count,
  },
  {
    id: 'waiting',
    label: '需等待达标',
    stats: block.value?.hot,
    count:
      block.value?.hot?.count ??
      (block.value && block.value.zero_count !== null
        ? block.value.count - block.value.zero_count
        : null),
  },
])
const comparison = computed(() =>
  Object.entries(props.metrics.by_set)
    .flatMap(([set, stats]) =>
      stats && stats.count > 0
        ? [{ set, mae: stats.mae, count: stats.count }]
        : [],
    )
    .sort((a, b) => b.mae - a.mae || a.set.localeCompare(b.set))
    .slice(0, 5),
)
const highestError = computed(() => comparison.value[0]?.mae ?? 0)
const zeroShare = computed(() => {
  const value = block.value
  return value && value.zero_count !== null && value.count > 0
    ? Math.min(100, Math.max(0, (100 * value.zero_count) / value.count))
    : null
})
</script>
<template>
  <div
    class="flex flex-col gap-4 rounded-lg border border-border-subtle bg-surface-raised p-4"
  >
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div class="text-sm text-text-secondary">
        <p>
          训练窗口 {{ formatDay(model.window_start) }} 至
          {{ formatDay(model.window_end) }}
        </p>
        <p>最近成功训练 {{ formatMinuteStamp(model.trained_at) }}</p>
      </div>
      <DtSelect v-model="scope" label="评估组合" :options="scopes" />
    </div>
    <template v-if="block">
      <figure v-if="zeroShare !== null" class="m-0">
        <figcaption class="mb-2 flex flex-wrap justify-between gap-2 text-sm">
          <span>开机即达标 {{ block.zero_count }} 次</span>
          <span>需等待达标 {{ block.count - (block.zero_count ?? 0) }} 次</span>
        </figcaption>
        <div
          aria-hidden="true"
          class="h-2 overflow-hidden rounded bg-border-strong"
        >
          <div
            class="h-full bg-accent-primary"
            :style="{ width: zeroShare + '%' }"
          />
        </div>
      </figure>
      <DtTable
        :rows="cohorts"
        :columns="COLUMNS"
        min-width="26rem"
        caption="开机折外预测误差"
        class="tabular-nums"
      >
        <template #cell-label="{ row }">{{ row.label }}</template>
        <template #cell-count="{ row }">{{ row.count ?? '—' }}</template>
        <template #cell-r2="{ row }">{{ formatR2(row.stats?.r2) }}</template>
        <template #cell-mse="{ row }">{{
          row.stats ? (row.stats.rmse ** 2).toFixed(2) : '—'
        }}</template>
        <template #cell-mae="{ row }">{{
          row.stats?.mae.toFixed(1) ?? '—'
        }}</template>
      </DtTable>
      <p class="text-xs text-text-secondary">
        全部开机包含实际达标时长为零的事件。R²
        衡量实测与预测的一致程度，实际时长相同或缺少指标时显示「—」。
      </p>
    </template>
    <p v-else class="text-sm text-text-secondary">此组合尚无折外评估样本。</p>
    <figure
      v-if="comparison.length > 1"
      class="m-0 border-t border-border-subtle pt-3"
    >
      <figcaption class="mb-2 text-sm font-medium">
        组合平均绝对误差
        <span class="font-normal text-text-secondary"
          >· 最高 {{ comparison.length }} 组</span
        >
      </figcaption>

      <button
        v-for="item in comparison"
        :key="item.set"
        type="button"
        :aria-pressed="scope === item.set"
        class="grid w-full cursor-pointer grid-cols-[minmax(5rem,1fr)_minmax(3rem,2fr)_auto] items-center gap-3 rounded px-1 py-1 text-left text-sm focus-visible:outline-2 focus-visible:outline-accent-primary"
        :aria-label="`${item.set}，平均绝对误差 ${formatMinutes(item.mae)}，${item.count} 次开机，查看此组合`"
        @click="scope = item.set"
      >
        <span class="break-words">{{ item.set }}</span>
        <span
          class="h-1.5 overflow-hidden rounded bg-border-subtle"
          aria-hidden="true"
          ><span
            class="block h-full bg-accent-primary"
            :style="{
              width: (highestError ? (100 * item.mae) / highestError : 0) + '%',
            }"
        /></span>
        <span class="tabular-nums">{{ formatMinutes(item.mae) }}</span>
      </button>
    </figure>
  </div>
</template>
