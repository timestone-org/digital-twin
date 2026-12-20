<script setup lang="ts">
/**
 * @fileoverview 图形上色属性编辑组件，支持在不上色、纯色与引用局部渐变之间切换并配置对应值。
 */
import { TWIN_2D_PAINT_KINDS } from '@dt/twin2d'
import type { Twin2dPaint, Twin2dPaintKind } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { computed } from 'vue'

import ColorField from '../../fields/ColorField.vue'

const props = defineProps<{
  modelValue: Twin2dPaint
  gradientIds?: readonly string[]
  label?: string
}>()

const emit = defineEmits<{ 'update:modelValue': [Twin2dPaint]; blur: [] }>()

const INHERITED_COLOR = 'currentColor' // 默认继承前景色
const DANGLING = '本图元里没有这个渐变，这一笔会整个不上色' // 悬空渐变引用提示文案

// 上色类型中文标签
const KIND_LABELS: Readonly<Record<Twin2dPaintKind, string>> = {
  none: '不上色',
  color: '纯色',
  gradient: '本图元的渐变',
}

const ids = computed<readonly string[]>(() => props.gradientIds ?? [])

const kindOptions = computed(() =>
  TWIN_2D_PAINT_KINDS.map((value) => ({
    value,
    label: KIND_LABELS[value],
    disabled: value === 'gradient' && ids.value.length === 0,
  })),
)

const color = computed<string | null>(() =>
  props.modelValue.kind === 'color' ? props.modelValue.color : null,
)

const gradientId = computed<string | null>(() =>
  props.modelValue.kind === 'gradient' ? props.modelValue.id : null,
)

const dangling = computed(
  () => gradientId.value !== null && !ids.value.includes(gradientId.value),
)

const gradientOptions = computed(() => {
  const known = ids.value.map((value) => ({ value, label: value }))
  const at = gradientId.value
  return at === null || !dangling.value
    ? known
    : [...known, { value: at, label: `${at}（不存在）` }]
})

/**
 * 切换上色类型并生成对应的默认配置。
 * @param next 目标上色类型值
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_PAINT_KINDS.find((item) => item === next)
  if (kind === undefined || kind === props.modelValue.kind) return
  if (kind === 'color') {
    emit('update:modelValue', { kind, color: INHERITED_COLOR })
    return
  }
  const first = ids.value[0]
  if (kind === 'none' || first === undefined) {
    emit('update:modelValue', { kind: 'none' })
    return
  }
  emit('update:modelValue', { kind: 'gradient', id: first })
}

/**
 * 更新纯色上色的颜色值。
 * @param next 新的颜色值
 */
function writeColor(next: string): void {
  if (color.value === null) return
  emit('update:modelValue', { kind: 'color', color: next })
}

/**
 * 更新渐变上色所引用的渐变标识。
 * @param id 渐变标识
 */
function writeGradient(id: string): void {
  if (gradientId.value === null) return
  emit('update:modelValue', { kind: 'gradient', id })
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtSelect
      :model-value="modelValue.kind"
      :options="kindOptions"
      :label="label ?? '上色'"
      size="sm"
      data-test="paint-kind"
      @update:model-value="writeKind"
    />

    <ColorField
      v-if="color !== null"
      :model-value="color"
      :fallback="INHERITED_COLOR"
      label="颜色"
      @update:model-value="writeColor"
    />

    <DtSelect
      v-if="gradientId !== null"
      :model-value="gradientId"
      :options="gradientOptions"
      label="渐变"
      size="sm"
      :error="dangling ? DANGLING : ''"
      data-test="paint-gradient"
      @update:model-value="writeGradient"
    />
  </div>
</template>
