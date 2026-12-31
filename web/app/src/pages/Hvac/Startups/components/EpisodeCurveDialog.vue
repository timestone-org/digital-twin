<script setup lang="ts">
/** @fileoverview 单次开关机事件温湿度过程曲线查看弹窗。 */
import type { AcUnit, DtSegmentedOption } from '@dt/contracts'
import { DtLineChart, DtModal, DtNotice, DtSegmented } from '@dt/ui'
import type { DtChartSeries } from '@dt/ui'

import ComplianceSummary from '@/features/hvac/ComplianceSummary.vue'

import type { EventKind, ShutdownEpisodeRow } from '../scripts/shutdownView'
import type { EpisodeRow } from '../scripts/startupView'

const props = withDefaults(
  defineProps<{
    eventKind?: EventKind
    modelValue: boolean
    row: EpisodeRow | ShutdownEpisodeRow | null
    units: readonly AcUnit[]
    serial: string
    options: readonly DtSegmentedOption[]
    series: readonly DtChartSeries[]
    loading: boolean
    error: string | null
  }>(),
  { eventKind: 'startup' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'update:serial': [value: string]
}>()
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="
      props.eventKind === 'shutdown'
        ? '关机过程温湿度曲线'
        : '开机过程温湿度曲线'
    "
    :description="
      props.row === null
        ? undefined
        : `${props.eventKind === 'shutdown' ? '全停' : '起始'} ${props.row.started} · ${props.row.combination}`
    "
    width="46rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-3">
      <ComplianceSummary :items="props.row?.episode.compliance ?? []" />
      <DtSegmented
        v-if="props.options.length > 1"
        :model-value="props.serial"
        :options="props.options"
        aria-label="选择空调"
        @update:model-value="emit('update:serial', $event)"
      />
      <DtNotice v-if="props.error" intent="danger">{{ props.error }}</DtNotice>
      <DtNotice v-else-if="props.options.length === 0" intent="info">
        本次运行组合未匹配到台账中的空调，无法绘制曲线。
      </DtNotice>
      <DtLineChart
        v-else
        :series="props.series"
        :loading="props.loading"
        height="20rem"
        :aria-label="
          props.eventKind === 'shutdown'
            ? '关机过程的温湿度曲线'
            : '开机过程的温湿度曲线'
        "
      />
    </div>
  </DtModal>
</template>
