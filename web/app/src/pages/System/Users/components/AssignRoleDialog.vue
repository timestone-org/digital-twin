<script setup lang="ts">
/** @fileoverview 改派用户角色弹窗，提交角色变更并展示接口返回的拒绝原因。 */
import { ref, watch } from 'vue'
import type { RoleSummary, UserBase } from '@dt/contracts'
import { DtButton, DtModal, DtNotice, DtSelect } from '@dt/ui'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'

const props = defineProps<{ user: UserBase | null; roles: RoleSummary[] }>()
const emit = defineEmits<{ close: []; saved: [message: string] }>()

const roleId = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

watch(
  () => props.user,
  (user) => {
    roleId.value = user?.role.id ?? ''
    error.value = null
  },
  { immediate: true },
)

/** 提交所选角色以改派目标用户角色。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const user = props.user
  if (!user) return
  busy.value = true
  error.value = null
  try {
    await admin.assignRole(user.id, roleId.value)
    emit('saved', '角色已改派')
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
    title="改派角色"
    :description="user ? `目标账号：${user.username}` : undefined"
    @update:model-value="
      () => {
        if (!busy) emit('close')
      }
    "
  >
    <DtSelect
      v-model="roleId"
      label="角色"
      :options="roles.map((role) => ({ value: role.id, label: role.name }))"
      hint="改派后按新角色重新计算有效权限，单独授予账号的直权仍保留。"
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
      <DtButton :loading="busy" @click="onSubmit">改派</DtButton>
    </template>
  </DtModal>
</template>
