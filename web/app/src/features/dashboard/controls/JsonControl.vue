<script setup lang="ts">
/** @fileoverview JSON 配置控件，支持编辑 JSON 文本并校验格式合法性。 */
import { DtNotice, DtTextarea } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const draft = ref('')
const parseError = ref<string | null>(null)

const serialized = computed(() =>
  props.value === undefined ? '' : JSON.stringify(props.value, null, 2),
)

/**
 * 判断当前草稿是否与目标 JSON 文本一致。
 * @param next 目标序列化文本
 */
function draftMatches(next: string): boolean {
  if (draft.value.trim() === '') return next === ''
  try {
    return JSON.stringify(JSON.parse(draft.value), null, 2) === next
  } catch {
    return false
  }
}

watch(
  serialized,
  (next) => {
    if (!draftMatches(next)) {
      draft.value = next
      parseError.value = null
    }
  },
  { immediate: true },
)

/**
 * 更新草稿文本并在格式合法时提交配置值。
 * @param text 输入的 JSON 文本
 */
function commit(text: string): void {
  draft.value = text
  if (text.trim() === '') {
    parseError.value = null
    emit('update', undefined, true)
    return
  }
  try {
    const parsed: unknown = JSON.parse(text)
    parseError.value = null
    emit('update', parsed, true)
  } catch {
    parseError.value = 'JSON 格式无效，修改未应用。'
  }
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <DtTextarea
      :id="controlId"
      :model-value="draft"
      size="sm"
      mono
      autosize
      :disabled="disabled === true"
      @update:model-value="commit"
    />
    <DtNotice v-if="parseError" intent="danger" icon="alert-triangle">
      {{ parseError }}
    </DtNotice>
  </div>
</template>
