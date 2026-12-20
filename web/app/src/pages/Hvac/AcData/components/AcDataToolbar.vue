<script setup lang="ts">
/** @fileoverview 空调数据页面顶部工具条，提供数据集、时间区间与视图切换。 */
import type { DtSegmentedOption, DtSelectOption } from '@dt/contracts'
import { DtButton, DtDateTimeInput, DtSegmented, DtSelect } from '@dt/ui'

import type { AcDataView } from '../scripts/useAcDataView'
import type { RangePreset } from '../scripts/acDataQuery'

// 视图呈现方式选项
const VIEW_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'table', label: '表格' },
  { value: 'chart', label: '折线' },
]

defineProps<{
  datasetOptions: readonly DtSelectOption[]
  datasetKey: string
  from: string
  to: string
  view: AcDataView
  presets: readonly RangePreset[]
  rangeError: string | null
}>()

const emit = defineEmits<{
  'update:datasetKey': [value: string]
  'update:from': [value: string]
  'update:to': [value: string]
  'update:view': [value: AcDataView]
  preset: [hours: number]
}>()

/**
 * 通知父级切换为有效的视图呈现方式。
 * @param value 选中的视图标识
 */
function onView(value: string): void {
  if (value === 'table' || value === 'chart') emit('update:view', value)
}
</script>

<template>
  <div
    class="flex shrink-0 flex-wrap items-end gap-3 rounded-lg border border-border-subtle bg-surface-raised p-3"
  >
    <DtSelect
      v-if="datasetOptions.length > 1"
      class="w-44"
      size="sm"
      :model-value="datasetKey"
      label="数据集"
      :options="datasetOptions"
      @update:model-value="emit('update:datasetKey', $event)"
    />
    <div class="w-52">
      <DtDateTimeInput
        size="sm"
        :model-value="from"
        label="开始时间"
        @update:model-value="emit('update:from', $event)"
      />
    </div>
    <div class="w-52">
      <DtDateTimeInput
        size="sm"
        :model-value="to"
        label="结束时间"
        @update:model-value="emit('update:to', $event)"
      />
    </div>
    <div class="flex items-center gap-1 rounded-md bg-surface-sunken">
      <DtButton
        v-for="preset in presets"
        :key="preset.hours"
        size="sm"
        variant="ghost"
        intent="neutral"
        @click="emit('preset', preset.hours)"
      >
        {{ preset.label }}
      </DtButton>
    </div>
    <DtSegmented
      class="ml-auto"
      size="sm"
      :model-value="view"
      :options="VIEW_OPTIONS"
      aria-label="呈现方式"
      @update:model-value="onView"
    />
    <p
      v-if="rangeError"
      class="m-0 basis-full text-xs text-state-danger"
      role="alert"
    >
      {{ rangeError }}
    </p>
  </div>
</template>
