<script setup lang="ts">
/** @fileoverview 点位表实时值单元格，展示读数、状态徽标与采样时间。 */
import { computed } from 'vue'
import type { PointSample } from '@dt/contracts'
import { DtTag, DtTooltip } from '@dt/ui'

import { formatTimestampMs } from '@/utils/datetime'
import { formatSample } from '../scripts/liveFormat'

const props = defineProps<{
  stale?: boolean
  sample: PointSample | undefined
  unit: string | null
}>()

const look = computed(() =>
  formatSample(props.sample, props.unit, undefined, props.stale),
)
const sampledAt = computed(() =>
  props.sample !== undefined && props.sample.state !== 'error'
    ? `采样时间：${formatTimestampMs(props.sample.timestampMs)}`
    : undefined,
)
</script>

<template>
  <div class="flex min-w-0 flex-col gap-0.5">
    <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <DtTooltip
        v-if="sample && sample.state !== 'error'"
        class="min-w-0 max-w-full"
        :content="look.text"
        tabindex="0"
      >
        <span class="truncate font-mono">{{ look.text }}</span>
      </DtTooltip>
      <span v-else class="font-mono">{{ look.text }}</span>
      <DtTooltip v-if="look.reason" :content="look.reason">
        <DtTag :intent="look.intent" size="sm">{{ look.badge }}</DtTag>
      </DtTooltip>
      <DtTag v-else-if="look.badge" :intent="look.intent" size="sm">
        {{ look.badge }}
      </DtTag>
    </div>
    <span
      v-if="look.at"
      class="text-2xs text-text-secondary"
      :title="sampledAt"
      >{{ look.at }}</span
    >
  </div>
</template>
