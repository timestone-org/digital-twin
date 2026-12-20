<script setup lang="ts">
/**
 * @fileoverview 角色新建与编辑弹窗，支持创建角色（可预填权限码）及修改角色信息。
 */
import { computed, ref, watch } from 'vue'
import type { RoleSummary } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice } from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'
import type { RoleFormTask } from '../scripts/roleFormTask'
import RolePermissionsField from './RolePermissionsField.vue'
import { usePermissionCatalog } from '@/features/permissions/usePermissionCatalog'

const props = defineProps<{ task: RoleFormTask | null }>()
const emit = defineEmits<{ close: []; saved: [message: string] }>()

const form = ref({ name: '', description: '' })
const codes = ref<Set<string>>(new Set())
const catalog = usePermissionCatalog()
const busy = ref(false)
const error = ref<string | null>(null)

const { isDirty } = useFormDirty([form, codes], () => props.task !== null)

const isEdit = computed(() => props.task?.mode === 'edit')
const nameLocked = computed(
  () => props.task?.mode === 'edit' && props.task.role.is_builtin,
)

const description = computed(() => {
  const task = props.task
  if (nameLocked.value)
    return '内置角色的名称和权限集由系统维护，仅可修改描述。'
  if (task === null || task.mode !== 'create' || task.codes.length === 0) {
    return undefined
  }
  const source = task.seededFrom
  const from = source === undefined ? '' : `来自「${source}」的`
  return `已预填 ${task.codes.length} 个${from}权限码，提交前可增删`
})

watch(
  () => props.task,
  (task) => {
    error.value = null
    if (task === null) return
    if (task.mode === 'edit') {
      form.value = {
        name: task.role.name,
        description: task.role.description ?? '',
      }
      codes.value = new Set()
      return
    }
    form.value = { name: task.name, description: task.description }
    codes.value = new Set(task.codes)
  },
  { immediate: true },
)

/**
 * 提交角色编辑内容。
 * @param role 待编辑的角色
 */
async function saveEdit(role: RoleSummary): Promise<void> {
  const changes = nameLocked.value
    ? { description: form.value.description }
    : { name: form.value.name, description: form.value.description }
  await admin.updateRole(role.id, changes)
  emit('saved', '角色已更新')
}

/** 提交新建角色及初始权限码。 */
async function saveCreate(): Promise<void> {
  const picked = [...codes.value].sort()
  await admin.createRole({
    name: form.value.name,
    description: form.value.description || undefined,
    codes: picked,
  })
  emit(
    'saved',
    picked.length > 0
      ? `角色已创建，并授予 ${picked.length} 个权限码`
      : '角色已创建，请继续配置权限。',
  )
}

/** 校验表单并提交角色保存请求。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const task = props.task
  if (task === null) return
  if (task.mode === 'create' && !catalog.ready.value) return
  busy.value = true
  error.value = null
  try {
    if (task.mode === 'edit') await saveEdit(task.role)
    else await saveCreate()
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
    :model-value="task !== null"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    :title="isEdit ? '编辑角色' : '新建角色'"
    :description="description"
    width="52rem"
    @update:model-value="
      () => {
        if (!busy) emit('close')
      }
    "
  >
    <form class="dt-form-grid" @submit.prevent="onSubmit">
      <DtInput
        v-model="form.name"
        label="角色名"
        :disabled="nameLocked"
        required
        hint="小写字母、数字与下划线，如 ops_engineer"
      />
      <DtInput v-model="form.description" label="描述" />

      <section v-if="!isEdit" class="dt-form-grid__wide">
        <h3 class="m-0 mb-2 text-xs font-semibold text-text-secondary">
          权限码
        </h3>
        <RolePermissionsField v-model="codes" />
      </section>

      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      <button type="submit" class="sr-only" tabindex="-1" aria-hidden="true" />
    </form>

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
      <DtButton
        :loading="busy"
        :disabled="!isEdit && !catalog.ready.value"
        @click="onSubmit"
      >
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
