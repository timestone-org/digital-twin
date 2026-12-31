<script setup lang="ts">
/**
 * @fileoverview 角色权限配置弹窗，用于覆盖式设置指定角色的权限码。
 */
import { computed, ref, watch } from 'vue'
import type { RoleSummary } from '@dt/contracts'
import { DtButton, DtModal, DtNotice, DtSpinner } from '@dt/ui'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'
import PermissionCodePicker from '@/features/permissions/PermissionCodePicker.vue'
import { usePermissionCatalog } from '@/features/permissions/usePermissionCatalog'

const props = defineProps<{ role: RoleSummary | null }>()
const emit = defineEmits<{ close: []; saved: [message: string] }>()

const catalog = usePermissionCatalog()
const selected = ref<Set<string>>(new Set())
const busy = ref(false)
const error = ref<string | null>(null)

const dirty = computed(() => {
  const role = props.role
  if (!role) return false
  const baseline = new Set(role.permissions)
  if (selected.value.size !== baseline.size) return true
  for (const code of baseline) {
    if (!selected.value.has(code)) return true
  }
  return false
})

watch(
  () => props.role,
  (role) => {
    error.value = null
    if (!role) return
    selected.value = new Set(role.permissions)
    void catalog.ensure()
  },
  { immediate: true },
)

/** 提交所选权限码以更新角色权限。 */
async function onSubmit(): Promise<void> {
  const role = props.role
  if (!role || busy.value || !catalog.ready.value) return
  busy.value = true
  error.value = null
  try {
    await admin.setRolePermissions(role.id, [...selected.value].sort())
    emit('saved', '角色权限已更新')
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
    :model-value="role !== null"
    :dirty="dirty"
    :prevent-close="busy"
    title="设置角色权限"
    width="52rem"
    :description="
      role
        ? `${role.name}。保存后仅保留已勾选的权限码，未勾选的权限将被移除。`
        : undefined
    "
    @update:model-value="emit('close')"
  >
    <DtNotice v-if="catalog.error.value" intent="danger">
      {{ catalog.error.value }}
    </DtNotice>
    <DtSpinner v-else-if="!catalog.ready.value" label="读取权限目录" />
    <PermissionCodePicker
      v-else
      v-model="selected"
      :groups="catalog.groups.value"
    />
    <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="emit('close')"
      >
        取消
      </DtButton>
      <DtButton
        :loading="busy"
        :disabled="!catalog.ready.value"
        @click="onSubmit"
      >
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
