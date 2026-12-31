<script setup lang="ts">
/** @fileoverview 空调原始数据折线视图，支持选择指标并展示趋势曲线及聚合粒度提示。 */
import { computed } from 'vue'
import type { AcMetric } from '@dt/contracts'
import { DtCheckbox, DtLineChart, DtNotice, DtPageState } from '@dt/ui'
import type { DtChartSeries } from '@dt/ui'

import { MAX_CHARTED_METRICS } from '../scripts/acDataQuery'

const props = defineProps<{
  metrics: readonly AcMetric[]
  selected: readonly string[]
  series: readonly DtChartSeries[]
  intervalMinutes: number
  loading: boolean
  error?: string | null
}>()

const emit = defineEmits<{ toggle: [metric: string]; retry: [] }>()

const isFull = computed(() => props.selected.length >= MAX_CHARTED_METRICS)
</script>

<template>
  <div
    class="flex min-h-0 flex-1 flex-col gap-3 rounded-lg border border-border-subtle bg-surface-raised p-4"
  >
    <fieldset
      class="m-0 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] items-center gap-x-3 gap-y-2 border-0 p-0"
    >
      <legend class="sr-only">选择曲线指标</legend>
      <DtCheckbox
        v-for="metric in metrics"
        :key="metric.key"
        :model-value="selected.includes(metric.key)"
        :label="metric.name"
        :disabled="isFull && !selected.includes(metric.key)"
        @update:model-value="emit('toggle', metric.key)"
      />
    </fieldset>

    <p class="text-xs text-text-secondary">
      <span v-if="intervalMinutes > 0">
        每点聚合 {{ intervalMinutes }} 分钟。
      </span>
      最多同时画 {{ MAX_CHARTED_METRICS }} 条；缺口表示那段时间没有采到数据。
    </p>

    <DtNotice v-if="selected.length === 0" intent="info">
      选择指标后即可查看对应曲线。
    </DtNotice>
    <DtPageState
      v-else-if="props.error"
      class="min-h-0 flex-1"
      :error="props.error"
      :empty="false"
      @retry="emit('retry')"
    />
    <DtLineChart
      v-else
      class="min-h-0 flex-1"
      height="100%"
      :series="series"
      :loading="loading"
      aria-label="空调原始数据趋势"
    />
  </div>
</template>
