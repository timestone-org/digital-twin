<script setup lang="ts">
/** @fileoverview 新建用户与编辑用户资料弹窗。 */
import { computed, ref, useId, watch } from 'vue'
import type { RoleSummary, UserBase } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect } from '@dt/ui'
import { useFormDirty } from '@/composables/useFormDirty'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'

const props = defineProps<{
  modelValue: boolean
  user: UserBase | null
  roles: RoleSummary[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string]
}>()

// 新建用户的表单初始值
const BLANK_FORM = {
  username: '',
  email: '',
  password: '',
  full_name: '',
  phone: '',
  role_id: '',
}

/**
 * 从角色列表中选取权限数量最少的新建默认角色 ID。
 * @param roles 可选角色列表
 */
function leastPrivilegedRoleId(roles: readonly RoleSummary[]): string {
  let picked: RoleSummary | undefined
  for (const role of roles) {
    if (
      picked === undefined ||
      role.permissions.length < picked.permissions.length
    ) {
      picked = role
    }
  }
  return picked?.id ?? ''
}

/**
 * 将用户资料或默认角色转换为表单值。
 * @param user 待编辑的用户资料，新建时为空
 * @param fallbackRoleId 新建时默认选中的角色 ID
 */
function toForm(user: UserBase | null, fallbackRoleId: string) {
  if (user === null) return { ...BLANK_FORM, role_id: fallbackRoleId }
  return {
    ...BLANK_FORM,
    username: user.username,
    email: user.email,
    full_name: user.full_name ?? '',
    phone: user.phone ?? '',
    role_id: user.role.id,
  }
}

const form = ref({ ...BLANK_FORM })
const busy = ref(false)
const error = ref<string | null>(null)
const formId = useId()

const { isDirty } = useFormDirty(
  () => form.value,
  () => props.modelValue,
)

const isEdit = computed(() => props.user !== null)
const roleOptions = computed(() =>
  props.roles.map((role) => ({ value: role.id, label: role.name })),
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    error.value = null
    form.value = toForm(props.user, leastPrivilegedRoleId(props.roles))
  },
  { immediate: true },
)

/** 提交新建用户或编辑资料表单。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  const username = form.value.username.trim()
  const email = form.value.email.trim()
  const fullName = form.value.full_name.trim()
  const phone = form.value.phone.trim()
  try {
    if (props.user) {
      await admin.updateUser(props.user.id, {
        email,
        full_name: fullName,
        phone,
      })
      emit('saved', '资料已更新')
    } else {
      await admin.createUser({
        username,
        email,
        password: form.value.password,
        role_id: form.value.role_id,
        full_name: fullName || undefined,
        phone: phone || undefined,
      })
      emit('saved', '用户已创建')
    }
    emit('update:modelValue', false)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    width="44rem"
    :model-value="modelValue"
    :dirty="isDirty"
    :prevent-close="busy"
    :title="isEdit ? '编辑资料' : '新建用户'"
    :description="
      isEdit
        ? '如需调整权限，请在用户列表中选择「改派角色」或「设置直权」。'
        : undefined
    "
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form :id="formId" class="dt-form-grid" @submit.prevent="onSubmit">
      <DtInput
        v-if="!isEdit"
        v-model="form.username"
        label="用户名"
        required
        hint="3–64 位，字母数字与 . _ -"
      />
      <DtInput v-model="form.email" label="邮箱" type="email" required />
      <DtInput
        v-if="!isEdit"
        v-model="form.password"
        label="初始密码"
        type="password"
        required
        hint="至少 10 位，且同时包含字母与数字"
        autocomplete="new-password"
      />
      <DtSelect
        v-if="!isEdit"
        v-model="form.role_id"
        label="角色"
        required
        :options="roleOptions"
      />
      <DtInput v-model="form.full_name" label="姓名" />
      <DtInput v-model="form.phone" label="手机号" />
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </form>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton type="submit" :form="formId" :loading="busy">保存</DtButton>
    </template>
  </DtModal>
</template>
