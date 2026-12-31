<script setup lang="ts">
/**
 * @fileoverview 长度值输入控件，支持数值、百分比、em 与 auto 格式输入，并可选允许留空。
 */
import { optionalLen } from '@dt/twin2d'
import type { Twin2dLen } from '@dt/twin2d'
import { DtInput } from '@dt/ui'
import { ref, watch } from 'vue'

const props = defineProps<{
  modelValue: Twin2dLen | null
  label?: string
  hint?: string
  placeholder?: string
  nullable?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dLen | null]
  blur: []
}>()

const draft = ref('')
const focused = ref(false)

/**
 * 将长度值格式化为输入框文本。
 * @param len 长度值或空值
 */
function textOf(len: Twin2dLen | null): string {
  if (len === null) return ''
  return typeof len === 'number' ? String(len) : len
}

watch(
  () => props.modelValue,
  (value) => {
    if (!focused.value) draft.value = textOf(value)
  },
  { immediate: true },
)

/** 标记输入框进入聚焦状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦并同步显示值后发出失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  draft.value = textOf(props.modelValue)
  emit('blur')
}

/**
 * 解析输入文本并按需发出更新后的长度值。
 * @param raw 输入框原始文本
 */
function write(raw: string): void {
  draft.value = raw
  const len = optionalLen(raw)
  if (len !== null) {
    emit('update:modelValue', len)
    return
  }
  if (props.nullable === true && raw.trim() === '') {
    emit('update:modelValue', null)
  }
}
</script>

<template>
  <div class="dt-t2-len" @focusin="onFocusIn" @focusout="onFocusOut">
    <DtInput
      :model-value="draft"
      :label="label ?? ''"
      :hint="hint ?? ''"
      :placeholder="placeholder ?? '24 / 50% / 1.5em / auto'"
      size="sm"
      @update:model-value="write"
    />
  </div>
</template>
