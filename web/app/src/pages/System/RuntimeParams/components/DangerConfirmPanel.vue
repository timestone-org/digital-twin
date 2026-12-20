<script setup lang="ts">
/** @fileoverview 危险变更确认面板，展示变更影响说明并校验确认词输入。 */
import { computed, ref } from 'vue'
import { DtButton, DtInput } from '@dt/ui'

import { CONFIRM_WORD } from '../scripts/runtimeParamsMeta'

defineProps<{ messages: readonly string[] }>()

const emit = defineEmits<{ cancel: []; confirm: [] }>()

const input = ref('')
const isOk = computed(() => input.value.trim() === CONFIRM_WORD)

/** 校验确认词通过后清空输入并提交确认事件。 */
function submit(): void {
  if (!isOk.value) return
  input.value = ''
  emit('confirm')
}
</script>

<template>
  <div
    class="flex flex-col gap-2 rounded-md border border-state-danger px-3 py-3"
    data-test="danger-confirm"
  >
    <p
      v-for="message in messages"
      :key="message"
      class="m-0 text-xs text-state-danger"
    >
      {{ message }}
    </p>
    <DtInput
      v-model="input"
      :placeholder="`请输入「${CONFIRM_WORD}」以继续`"
      data-test="danger-confirm-input"
    />
    <div class="flex justify-end gap-2">
      <DtButton variant="ghost" size="sm" @click="emit('cancel')">
        取消
      </DtButton>
      <DtButton
        intent="danger"
        size="sm"
        :disabled="!isOk"
        data-test="danger-confirm-ok"
        @click="submit"
      >
        确认保存
      </DtButton>
    </div>
  </div>
</template>
