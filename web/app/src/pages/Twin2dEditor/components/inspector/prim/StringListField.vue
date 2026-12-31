<script setup lang="ts">
/**
 * @fileoverview 逗号分隔字符串列表输入控件，用于编辑标签取值或字段名单等字符串集合。
 */
import { DtInput } from '@dt/ui'
import { ref, watch } from 'vue'

const props = defineProps<{
  modelValue: readonly string[]
  label?: string
  hint?: string
  error?: string
  placeholder?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly string[]]
  blur: []
}>()

const SEP = /[,，]/ // 列表项分隔符正则
const draft = ref('')
const focused = ref(false)

watch(
  () => props.modelValue,
  (value) => {
    if (!focused.value) draft.value = value.join(', ')
  },
  { immediate: true },
)

/** 标记输入框进入聚焦状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦并同步显示文本后发出失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  draft.value = props.modelValue.join(', ')
  emit('blur')
}

/**
 * 将原始输入文本按逗号拆分为非空字符串列表。
 * @param raw 输入框原始文本
 */
function parse(raw: string): string[] {
  return raw
    .split(SEP)
    .map((one) => one.trim())
    .filter((one) => one !== '')
}

/**
 * 更新输入草稿并发出解析后的字符串列表。
 * @param raw 输入框原始文本
 */
function write(raw: string): void {
  draft.value = raw
  emit('update:modelValue', parse(raw))
}
</script>

<template>
  <div class="dt-t2-list" @focusin="onFocusIn" @focusout="onFocusOut">
    <DtInput
      :model-value="draft"
      :label="label ?? ''"
      :hint="hint ?? ''"
      :error="error ?? ''"
      :placeholder="placeholder ?? '按逗号分隔'"
      size="sm"
      @update:model-value="write"
    />
  </div>
</template>
