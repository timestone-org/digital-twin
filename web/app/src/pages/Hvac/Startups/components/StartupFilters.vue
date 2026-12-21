<script setup lang="ts">
/** @fileoverview 开关机事件页面的事件类型切换与车间、房间、结果、运行组合筛选栏。 */
import { computed } from 'vue'
import type { CombinationCoverage, DtSelectOption } from '@dt/contracts'
import { DtSegmented, DtSelect } from '@dt/ui'

import {
  EVENT_KIND_OPTIONS,
  shutdownOutcomeOptions,
  type EventKind,
} from '../scripts/shutdownView'
import { combinationOptions, outcomeOptions } from '../scripts/startupView'

const props = withDefaults(
  defineProps<{
    eventKind?: EventKind
    workshopId: string
    workshopOptions: readonly DtSelectOption[]
    roomId: string
    roomOptions: readonly DtSelectOption[]
    outcome: string
    combination: string
    coverage: readonly CombinationCoverage[]
  }>(),
  { eventKind: 'startup' },
)

const emit = defineEmits<{
  'update:eventKind': [value: EventKind]
  'update:workshopId': [value: string]
  'update:roomId': [value: string]
  'update:outcome': [value: string]
  'update:combination': [value: string]
}>()

const combinations = computed(() => combinationOptions(props.coverage))
const outcomes = computed(() =>
  props.eventKind === 'shutdown' ? shutdownOutcomeOptions() : outcomeOptions(),
)

function onKindChange(value: string): void {
  if (value === 'startup' || value === 'shutdown') {
    emit('update:eventKind', value)
  }
}
</script>

<template>
  <div
    class="flex shrink-0 flex-wrap items-end gap-3 rounded-lg border border-border-subtle bg-surface-raised px-4 py-3"
  >
    <div class="shrink-0">
      <DtSegmented
        size="sm"
        :model-value="props.eventKind"
        :options="EVENT_KIND_OPTIONS"
        aria-label="事件类型"
        @update:model-value="onKindChange"
      />
    </div>
    <div
      class="grid min-w-0 flex-1 grid-cols-[1fr_1.3fr_1fr_1.5fr] items-end gap-3"
    >
      <DtSelect
        class="min-w-0"
        size="sm"
        :model-value="props.workshopId"
        label="车间"
        :options="props.workshopOptions"
        @update:model-value="emit('update:workshopId', $event)"
      />
      <DtSelect
        class="min-w-0"
        size="sm"
        :model-value="props.roomId"
        label="房间"
        :disabled="props.roomOptions.length === 0"
        :options="props.roomOptions"
        @update:model-value="emit('update:roomId', $event)"
      />
      <DtSelect
        class="min-w-0"
        size="sm"
        :model-value="props.outcome"
        label="结果"
        :options="outcomes"
        @update:model-value="emit('update:outcome', $event)"
      />
      <DtSelect
        class="min-w-0"
        size="sm"
        :model-value="props.combination"
        :label="props.eventKind === 'shutdown' ? '停前组合' : '运行组合'"
        :options="combinations"
        @update:model-value="emit('update:combination', $event)"
      />
    </div>
  </div>
</template>
