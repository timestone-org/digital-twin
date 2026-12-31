<script setup lang="ts">
/** @fileoverview 引脚符号编辑表单，用于配置伸出长度、填充方式、几何图形与描边层。 */
import { TWIN_2D_PAINT_KINDS } from '@dt/twin2d'
import type { Twin2dPaintKind, Twin2dPinMarker } from '@dt/twin2d'
import { DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import ColorField from './ColorField.vue'
import GeometryField from './GeometryField.vue'
import StrokePassList from './StrokePassList.vue'

const props = defineProps<{ modelValue: Twin2dPinMarker }>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dPinMarker]
  blur: []
}>()

const INHERITED_COLOR = 'currentColor' // 默认继承当前前景色

const LENGTH_RANGE = { min: 1, step: 1 } // 伸出长度最小值与步长

// 填充方式显示文案
const PAINT_LABELS: Readonly<Record<Twin2dPaintKind, string>> = {
  none: '不填充',
  color: '纯色',
  gradient: '渐变（引脚用不了）',
}

// 填充方式下拉选项
const PAINT_OPTIONS = TWIN_2D_PAINT_KINDS.map((value) => ({
  value,
  label: PAINT_LABELS[value],
  disabled: value === 'gradient',
}))

/** 当前纯色填充颜色值。 */
const fillColor = computed<string | null>(() => {
  const fill = props.modelValue.fill
  return fill.kind === 'color' ? fill.color : null
})

/**
 * 更新引脚符号配置。
 * @param patch 待更新的字段
 */
function write(patch: Partial<Twin2dPinMarker>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 切换引脚填充方式。
 * @param next 目标填充方式
 */
function writeFillKind(next: string): void {
  if (next === props.modelValue.fill.kind) return
  if (next === 'none') write({ fill: { kind: 'none' } })
  else if (next === 'color') {
    write({ fill: { kind: 'color', color: INHERITED_COLOR } })
  }
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        :model-value="modelValue.length"
        :range="LENGTH_RANGE"
        label="伸出长度"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="pin-length"
        @update:model-value="write({ length: $event ?? 1 })"
      />
      <DtSelect
        :model-value="modelValue.fill.kind"
        :options="PAINT_OPTIONS"
        label="填充"
        size="sm"
        data-test="pin-fill"
        @update:model-value="writeFillKind"
      />
    </div>

    <ColorField
      v-if="fillColor !== null"
      :model-value="fillColor"
      :fallback="INHERITED_COLOR"
      label="填充色"
      @update:model-value="write({ fill: { kind: 'color', color: $event } })"
      @blur="emit('blur')"
    />

    <GeometryField
      :model-value="modelValue.shape"
      @update:model-value="write({ shape: $event })"
      @blur="emit('blur')"
    />

    <StrokePassList
      :model-value="modelValue.strokes"
      hint="未配置描边时，保存后将使用 2 px 的默认描边。"
      @update:model-value="write({ strokes: $event })"
      @blur="emit('blur')"
    />
  </div>
</template>
