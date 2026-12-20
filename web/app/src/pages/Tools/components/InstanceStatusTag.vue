<script setup lang="ts">
/** @fileoverview OPC UA 实例运行状态标签组件，同时反映实际运行状态与期望状态。 */
import { computed } from 'vue'
import type { OpcuaDesiredState } from '@dt/contracts'
import { DtTag } from '@dt/ui'

const props = defineProps<{
  isRunning: boolean
  desiredState: OpcuaDesiredState
}>()

const state = computed(() => {
  const wantsRunning = props.desiredState === 'running'
  if (props.isRunning && wantsRunning) {
    return { label: '运行中', intent: 'success' } as const
  }
  if (!props.isRunning && !wantsRunning) {
    return { label: '已停止', intent: 'neutral' } as const
  }
  return props.isRunning
    ? ({ label: '停止中', intent: 'warning' } as const)
    : ({ label: '未就绪', intent: 'danger' } as const)
})
</script>

<template>
  <DtTag :intent="state.intent" size="sm">{{ state.label }}</DtTag>
</template>
