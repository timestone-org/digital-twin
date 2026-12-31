<script setup lang="ts">
/** @fileoverview 重置他人账号密码弹窗。 */
import { ref, useId, watch } from 'vue'
import type { UserBase } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice } from '@dt/ui'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'

const props = defineProps<{ user: UserBase | null }>()
const emit = defineEmits<{ close: []; saved: [message: string] }>()

const password = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const formId = useId()

watch(
  () => props.user,
  () => {
    password.value = ''
    error.value = null
  },
  { immediate: true },
)

/** 非忙碌状态下请求关闭弹窗。 */
function close(): void {
  if (!busy.value) emit('close')
}

/** 提交新密码以重置目标用户密码。 */
async function onSubmit(): Promise<void> {
  if (busy.value || password.value.length === 0) return
  const user = props.user
  if (!user) return
  busy.value = true
  error.value = null
  try {
    await admin.resetUserPassword(user.id, password.value)
    emit('saved', '密码已重置')
    emit('close')
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="user !== null"
    :dirty="password.length > 0"
    :prevent-close="busy"
    :close-on-backdrop="!busy"
    title="重置密码"
    :description="user ? `目标账号：${user.username}` : undefined"
    @update:model-value="close"
  >
    <form :id="formId" class="flex flex-col gap-3" @submit.prevent="onSubmit">
      <DtInput
        v-model="password"
        label="新密码"
        type="password"
        required
        hint="至少 10 位，且同时包含字母与数字"
        autocomplete="new-password"
      />
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </form>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="close"
      >
        取消
      </DtButton>
      <DtButton
        type="submit"
        :form="formId"
        intent="danger"
        :disabled="password.length === 0"
        :loading="busy"
      >
        重置
      </DtButton>
    </template>
  </DtModal>
</template>
