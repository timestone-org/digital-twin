<script setup lang="ts">
/** @fileoverview 设置用户直权弹窗，展示角色继承权限并覆盖更新用户直权。 */
import { onUnmounted, ref, watch } from 'vue'
import type { UserBase } from '@dt/contracts'
import { DtButton, DtModal, DtNotice, DtSpinner } from '@dt/ui'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import PermissionCodePicker from '@/features/permissions/PermissionCodePicker.vue'
import { usePermissionCatalog } from '@/features/permissions/usePermissionCatalog'

const props = defineProps<{ user: UserBase | null }>()
const emit = defineEmits<{ close: []; saved: [message: string] }>()

const catalog = usePermissionCatalog()
const roleCodes = ref<Set<string>>(new Set())
const roleOnlyCodes = ref<Set<string>>(new Set())
const selected = ref<Set<string>>(new Set())
const loading = ref(false)
const ready = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

const raced = useRacedFetch()

watch(
  () => props.user,
  async (user) => {
    error.value = null
    ready.value = false
    selected.value = new Set()
    roleCodes.value = new Set()
    roleOnlyCodes.value = new Set()
    if (!user) {
      raced.cancel()
      return
    }
    loading.value = true
    await raced.run(
      (signal) =>
        Promise.all([admin.getUser(user.id, signal), catalog.ensure()]),
      {
        ok: ([detail]) => {
          if (catalog.error.value !== null) {
            error.value = catalog.error.value
            return
          }
          selected.value = new Set(detail.direct_permissions)
          roleCodes.value = new Set(detail.role_permissions)
          roleOnlyCodes.value = new Set(
            detail.role_permissions.filter((code) => !selected.value.has(code)),
          )
          ready.value = true
        },
        fail: (caught) => (error.value = describeError(caught)),
        settled: () => (loading.value = false),
      },
    )
  },
  { immediate: true },
)

onUnmounted(() => {
  raced.cancel()
})

/** 提交当前选中的权限码集合以覆盖用户直权。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const user = props.user
  if (!user || !ready.value) return
  busy.value = true
  error.value = null
  try {
    await admin.setDirectPermissions(user.id, [...selected.value])
    emit('saved', '直权已更新')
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
    title="设置直权"
    width="52rem"
    :description="
      user
        ? `目标账号为 ${user.username}。勾选的权限码将单独授予该账号，称为直权。标有「角色已含」的权限由角色授予。`
        : undefined
    "
    @update:model-value="
      () => {
        if (!busy) emit('close')
      }
    "
  >
    <div v-if="loading" class="flex justify-center py-8">
      <DtSpinner label="正在读取账号直权…" />
    </div>

    <DtNotice v-else-if="!ready" intent="danger" icon="alert-circle">
      {{ error ?? '直权加载失败，请关闭窗口后重新打开。' }}
    </DtNotice>

    <template v-else>
      <PermissionCodePicker
        v-model="selected"
        :groups="catalog.groups.value"
        :locked="roleOnlyCodes"
        :inherited="roleCodes"
      />
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </template>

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
      <DtButton :loading="busy" :disabled="!ready" @click="onSubmit">
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
