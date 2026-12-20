<script setup lang="ts">
/**
 * @fileoverview 联动目标节点多选控件，维护目标节点标识列表。
 */
import type { DtSelectOption } from '@dt/contracts'
import { DtCheckbox } from '@dt/ui'

const props = defineProps<{
  label: string
  targets: readonly string[]
  options: readonly DtSelectOption[]
}>()

const emit = defineEmits<{ 'update:targets': [targets: string[]] }>()

/**
 * 判断指定节点是否已选中。
 * @param nodeId 节点标识
 */
function isPicked(nodeId: string): boolean {
  return props.targets.includes(nodeId)
}

/**
 * 切换指定节点的选中状态。
 * @param nodeId 节点标识
 * @param picked 是否选中
 */
function onToggle(nodeId: string, picked: boolean): void {
  const rest = props.targets.filter((id) => id !== nodeId)
  emit('update:targets', picked ? [...rest, nodeId] : rest)
}
</script>

<template>
  <fieldset class="m-0 min-w-0 border-0 p-0">
    <legend class="mb-1.5 text-xs text-text-secondary">{{ label }}</legend>
    <div
      class="dt-config-grid max-h-40 overflow-y-auto [overflow-wrap:anywhere]"
    >
      <DtCheckbox
        v-for="option in options"
        :key="option.value"
        :model-value="isPicked(option.value)"
        :label="option.label"
        :data-test="`ix-target-${option.value}`"
        @update:model-value="onToggle(option.value, $event)"
      />
    </div>
  </fieldset>
</template>
