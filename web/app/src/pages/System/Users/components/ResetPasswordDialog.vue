<script setup lang="ts">
/** @fileoverview 重置他人账号密码弹窗。 */
import { ref, watch } from 'vue'
import type { UserBase } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice } from '@dt/ui'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'

const props = defineProps<{ user: UserBase | null }>()
const emit = defineEmits<{ close: []; saved: [message: string] }>()

const password = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

watch(
  () => props.user,
  () => {
    password.value = ''
    error.value = null
  },
  { immediate: true },
)

/** 提交新密码以重置目标用户密码。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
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
    :close-on-backdrop="!busy"
    title="重置密码"
    :description="user ? `目标账号：${user.username}` : undefined"
    @update:model-value="
      () => {
        if (!busy) emit('close')
      }
    "
  >
    <DtInput
      v-model="password"
      label="新密码"
      type="password"
      hint="至少 10 位，且同时包含字母与数字"
      autocomplete="new-password"
    />
    <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="
          () => {
            if (!busy) emit('close')
          }
        "
      >
        取消
      </DtButton>
      <DtButton intent="danger" :loading="busy" @click="onSubmit">
        重置
      </DtButton>
    </template>
  </DtModal>
</template>
