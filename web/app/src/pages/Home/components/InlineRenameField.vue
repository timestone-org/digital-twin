<script setup lang="ts">
/** @fileoverview 内联重命名输入框，支持确认提交与取消还原。 */

import { onMounted, ref, watch } from 'vue'
import { DtInput } from '@dt/ui'

/** 内联输入框实例的聚焦句柄。 */
interface InputHandle {
  inputEl: HTMLInputElement | null
}

const props = defineProps<{ value: string; label: string }>()

const emit = defineEmits<{ commit: [name: string]; cancel: [] }>()

const draft = ref('')
const field = ref<InputHandle | null>(null)
let isSettled = false

const stopSync = watch(
  () => props.value,
  (next) => (draft.value = next),
  {
    immediate: true,
  },
)
stopSync()

onMounted(() => {
  const element = field.value?.inputEl
  element?.focus()
  element?.select()
})

/** 提交当前输入的名称，空值或未变更时视为取消。 */
function commit(): void {
  if (isSettled) return
  isSettled = true
  const name = draft.value.trim()
  if (name === '' || name === props.value) emit('cancel')
  else emit('commit', name)
}

/** 取消当前重命名操作。 */
function cancel(): void {
  if (isSettled) return
  isSettled = true
  emit('cancel')
}

/**
 * 处理键盘事件，按下 Escape 时取消重命名。
 * @param event 键盘事件
 */
function onKeystate(event: KeyboardEvent): void {
  if (event.key === 'Escape') cancel()
}
</script>

<template>
  <DtInput
    ref="field"
    v-model="draft"
    size="sm"
    class="min-w-0 flex-1"
    :aria-label="label"
    data-test="inline-rename"
    @enter="commit"
    @keystate="onKeystate"
    @blur="commit"
    @click.stop
  />
</template>
