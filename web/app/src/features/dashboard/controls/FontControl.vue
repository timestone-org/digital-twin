<script setup lang="ts">
/** @fileoverview 字体配置控件，提供字体族、字号、字重、字间距与颜色编辑。 */
import type { DtSelectOption } from '@dt/contracts'
import { readRecord } from '@dt/modules'
import { DtColorInput, DtInput, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { patchKey, subNumber, subText } from './coerce'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

// 字重预设选项
const WEIGHT_OPTIONS: readonly DtSelectOption[] = [
  { value: '', label: '跟随主题' },
  { value: '400', label: '常规 400' },
  { value: '500', label: '中等 500' },
  { value: '600', label: '加粗 600' },
  { value: '700', label: '粗 700' },
]

const LETTER_SPACING_RANGE = { step: 0.1 } // 字间距调节步长

const font = computed(() => readRecord(props.value))
const family = computed(() => subText(font.value, 'family'))
const size = computed(() => subNumber(font.value, 'size'))
const letterSpacing = computed(() => subNumber(font.value, 'letterSpacing'))
const color = computed(() => subText(font.value, 'color'))

const weight = computed(() => {
  const raw = font.value['weight']
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  return typeof raw === 'string' ? raw : ''
})

const weightOptions = computed<DtSelectOption[]>(() => {
  const listed = [...WEIGHT_OPTIONS]
  const current = weight.value
  if (current !== '' && !listed.some((option) => option.value === current)) {
    listed.push({ value: current, label: current })
  }
  return listed
})

/**
 * 更新字体配置中的单个子键。
 * @param key 子键名称
 * @param next 新的子键值
 * @param isContinuous 是否为连续输入
 */
function patch(key: string, next: unknown, isContinuous: boolean): void {
  const patched = patchKey(font.value, key, next)
  if (props.updateSubkey) props.updateSubkey(key, patched[key], isContinuous)
  else emit('update', patched, isContinuous)
}

/**
 * 提交选中的字重值。
 * @param raw 字重选项文本
 */
function pickWeight(raw: string): void {
  const asNumber = Number(raw)
  patch(
    'weight',
    Number.isFinite(asNumber) && raw !== '' ? asNumber : raw,
    false,
  )
}
</script>

<template>
  <div class="dt-config-grid">
    <DtInput
      label="字体族"
      class="dt-config-grid__wide"
      :model-value="family"
      size="sm"
      :disabled="disabled"
      placeholder="跟随主题；或 sans-serif"
      @update:model-value="patch('family', $event, true)"
    />
    <DtNumberInput
      label="字号 (px)"
      :model-value="size"
      size="sm"
      :disabled="disabled"
      :steppers="false"
      @update:model-value="patch('size', $event, true)"
    />
    <DtSelect
      label="字重"
      :model-value="weight"
      :options="weightOptions"
      size="sm"
      :disabled="disabled"
      aria-label="字重"
      @update:model-value="pickWeight"
    />
    <DtNumberInput
      label="字间距 (px)"
      :model-value="letterSpacing"
      :range="LETTER_SPACING_RANGE"
      size="sm"
      :disabled="disabled"
      :steppers="false"
      @update:model-value="patch('letterSpacing', $event, true)"
    />
    <DtColorInput
      label="颜色"
      :model-value="color"
      size="sm"
      :disabled="disabled"
      @update:model-value="patch('color', $event, true)"
    />
  </div>
</template>
