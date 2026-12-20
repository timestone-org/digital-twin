<script setup lang="ts">
/**
 * @fileoverview 边框配置字段，支持设置线宽、线型、边框颜色以及四条边的显示开关。
 */
import { TWIN_2D_BORDER_STYLES } from '@dt/twin2d'
import type { Twin2dBorder, Twin2dBorderStyle } from '@dt/twin2d'
import { DtCheckbox, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import ColorField from '../../fields/ColorField.vue'

const props = defineProps<{ modelValue: Twin2dBorder; label?: string }>()

const emit = defineEmits<{ 'update:modelValue': [Twin2dBorder]; blur: [] }>()

// 默认继承边框色
const INHERITED_COLOR = 'currentColor'

// 边框线宽输入范围
const WIDTH_RANGE = { min: 0, step: 0.5 }

// 未选择任何边框边时的提示
const NO_SIDE = '未选择边框位置，边框将不显示。'

// 线宽为零时的提示
const NO_WIDTH = '线宽为 0 时不显示边框。如需移除边框，请将线型设为「无」。'

// 边框线型标签映射
const STYLE_LABELS: Readonly<Record<Twin2dBorderStyle, string>> = {
  solid: '实线',
  dashed: '虚线',
  dotted: '点线',
  none: '无',
}

// 四条边框位置配置项
const SIDE_CELLS = [
  { key: 'top', label: '上' },
  { key: 'right', label: '右' },
  { key: 'bottom', label: '下' },
  { key: 'left', label: '左' },
] as const satisfies readonly {
  key: keyof Twin2dBorder['sides']
  label: string
}[]

// 边框线型下拉选项
const STYLE_OPTIONS = TWIN_2D_BORDER_STYLES.map((value) => ({
  value,
  label: STYLE_LABELS[value],
}))

const sides = computed(() => props.modelValue.sides)

const noSide = computed(
  () =>
    !sides.value.top &&
    !sides.value.right &&
    !sides.value.bottom &&
    !sides.value.left,
)

/**
 * 向外发送更新后的边框配置。
 * @param patch 要更新的边框字段
 */
function write(patch: Partial<Twin2dBorder>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 切换边框线型。
 * @param next 目标线型取值
 */
function writeStyle(next: string): void {
  const style = TWIN_2D_BORDER_STYLES.find((item) => item === next)
  if (style !== undefined) write({ style })
}

/**
 * 切换指定方向的边框显示状态。
 * @param key 边框方向键名
 * @param on 是否显示该边
 */
function writeSide(key: keyof Twin2dBorder['sides'], on: boolean): void {
  write({ sides: { ...sides.value, [key]: on } })
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <p class="text-xs text-text-secondary">{{ label ?? '边框' }}</p>

    <div class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        :model-value="modelValue.width"
        :range="WIDTH_RANGE"
        label="线宽"
        unit="px"
        size="sm"
        :steppers="false"
        :hint="modelValue.width === 0 ? NO_WIDTH : ''"
        data-test="border-width"
        @update:model-value="write({ width: $event ?? 0 })"
      />
      <DtSelect
        :model-value="modelValue.style"
        :options="STYLE_OPTIONS"
        label="线型"
        size="sm"
        data-test="border-style"
        @update:model-value="writeStyle"
      />
    </div>

    <ColorField
      :model-value="modelValue.color"
      :fallback="INHERITED_COLOR"
      label="边框色"
      @update:model-value="write({ color: $event })"
    />

    <div class="grid grid-cols-4 gap-1" role="group" aria-label="边框位置">
      <DtCheckbox
        v-for="cell in SIDE_CELLS"
        :key="cell.key"
        :model-value="sides[cell.key]"
        :label="cell.label"
        :data-test="`border-side-${cell.key}`"
        @update:model-value="writeSide(cell.key, $event)"
      />
    </div>

    <p v-if="noSide" class="text-xs text-state-danger" data-test="border-none">
      {{ NO_SIDE }}
    </p>
  </div>
</template>
