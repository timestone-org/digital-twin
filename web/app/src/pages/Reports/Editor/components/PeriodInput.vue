<script setup lang="ts">
/** @fileoverview 按模板周期提供格式提示与上/下一期快速步进的报告期输入。 */
import { computed } from 'vue'
import { DtIconButton, DtInput } from '@dt/ui'
import type { ReportTemplate } from '@dt/contracts'
import { stepReportPeriod } from '../../scripts/reportPeriod'

const props = defineProps<{
  modelValue: string
  granularity: ReportTemplate['granularity']
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const placeholder = computed(() => {
  if (props.granularity === 'day') return 'YYYY-MM-DD'
  if (props.granularity === 'quarter') return 'YYYYQ1'
  if (props.granularity === 'year') return 'YYYY'
  return 'YYYY-MM'
})

/** 按模板周期向前或向后步进报告期。 @param delta 步进方向 */
function step(delta: -1 | 1): void {
  const next = stepReportPeriod(props.modelValue, props.granularity, delta)
  if (next !== props.modelValue) emit('update:modelValue', next)
}
</script>

<template>
  <div class="inline-flex items-center gap-1">
    <DtIconButton
      size="sm"
      variant="ghost"
      intent="neutral"
      icon="chevron-left"
      label="上一报告期"
      :disabled="disabled || !modelValue.trim()"
      @click="step(-1)"
    />
    <DtInput
      :model-value="modelValue"
      class="w-32"
      size="sm"
      aria-label="报告期"
      :placeholder="placeholder"
      :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <DtIconButton
      size="sm"
      variant="ghost"
      intent="neutral"
      icon="chevron-right"
      label="下一报告期"
      :disabled="disabled || !modelValue.trim()"
      @click="step(1)"
    />
  </div>
</template>
