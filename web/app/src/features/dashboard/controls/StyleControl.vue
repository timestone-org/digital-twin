<script setup lang="ts">
/** @fileoverview `style` 类型配置控件，编辑前景色、背景、边框、圆角、阴影、内边距与不透明度。 */
import { readRecord } from '@dt/modules'
import { DtColorInput, DtInput, DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

import { patchKey, subNumber, subText } from './coerce'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const OPACITY_RANGE = { min: 0, max: 1, step: 0.05 } // 不透明度比例范围（0–1）

const slot = computed(() => readRecord(props.value))
const color = computed(() => subText(slot.value, 'color'))
const background = computed(() => subText(slot.value, 'background'))
const border = computed(() => subText(slot.value, 'border'))
const boxShadow = computed(() => subText(slot.value, 'boxShadow'))
const padding = computed(() => subText(slot.value, 'padding'))
const borderRadius = computed(() => subNumber(slot.value, 'borderRadius'))
const opacity = computed(() => subNumber(slot.value, 'opacity'))

/**
 * 更新样式对象中的单个子键。
 * @param key 样式子键名
 * @param next 新的子键值
 * @param isContinuous 是否属于连续输入
 */
function patch(key: string, next: unknown, isContinuous: boolean): void {
  const patched = patchKey(slot.value, key, next)
  if (props.updateSubkey) props.updateSubkey(key, patched[key], isContinuous)
  else emit('update', patched, isContinuous)
}
</script>

<template>
  <div class="dt-config-grid">
    <DtColorInput
      label="前景色"
      :model-value="color"
      size="sm"
      :disabled="disabled"
      @update:model-value="patch('color', $event, true)"
    />
    <DtColorInput
      label="背景"
      :model-value="background"
      size="sm"
      :disabled="disabled"
      @update:model-value="patch('background', $event, true)"
    />
    <DtInput
      label="边框 (CSS border)"
      class="dt-config-grid__wide"
      :model-value="border"
      size="sm"
      :disabled="disabled"
      placeholder="1px solid var(--border-default)"
      @update:model-value="patch('border', $event, true)"
    />
    <DtNumberInput
      label="圆角 (px)"
      :model-value="borderRadius"
      size="sm"
      :disabled="disabled"
      :steppers="false"
      @update:model-value="patch('borderRadius', $event, true)"
    />
    <DtNumberInput
      label="不透明度"
      :model-value="opacity"
      :range="OPACITY_RANGE"
      size="sm"
      :disabled="disabled"
      :steppers="false"
      @update:model-value="patch('opacity', $event, true)"
    />
    <DtInput
      label="内边距 (CSS)"
      :model-value="padding"
      size="sm"
      :disabled="disabled"
      placeholder="8px 12px"
      @update:model-value="patch('padding', $event, true)"
    />
    <DtInput
      label="阴影 (CSS)"
      class="dt-config-grid__wide"
      :model-value="boxShadow"
      size="sm"
      :disabled="disabled"
      placeholder="0 0 12px var(--accent-primary)"
      @update:model-value="patch('boxShadow', $event, true)"
    />
  </div>
</template>
