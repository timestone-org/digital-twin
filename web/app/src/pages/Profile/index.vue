<script setup lang="ts">
/**
 * @fileoverview 个人资料自服务页面，提供身份权限展示、资料编辑与密码修改。
 */
import { computed, onMounted, ref, watch, type Ref } from 'vue'
import { ERROR_CODES, PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtCard, DtInput, DtNotice } from '@dt/ui'

import * as authApi from '@/api/auth'
import { BizError } from '@/api/client'
import { AppShell } from '@/components/layout'
import { STORAGE_KEYS, writeItem } from '@/features/auth/tokenStore'
import { usePermissionCatalog } from '@/features/permissions/usePermissionCatalog'
import { useAuthStore } from '@/stores/auth'
import IdentityCard from './components/IdentityCard.vue'
import PermissionCard from './components/PermissionCard.vue'

// 可读取权限目录中文说明所需的权限集合
const CATALOG_PERMISSIONS = [
  PERMISSION_CODES.userView,
  PERMISSION_CODES.roleManage,
  PERMISSION_CODES.routeRuleManage,
] as const
const MIN_PASSWORD_LENGTH = 10 // 新密码最短长度要求

const auth = useAuthStore()
const catalog = usePermissionCatalog()

const roleCodes = computed(() => auth.user?.role_permissions ?? [])
const directCodes = computed(() => auth.user?.direct_permissions ?? [])

const permissionStats = computed(() => [
  { key: 'total', label: '有效权限码', value: auth.permissions.size },
  { key: 'role', label: '来自角色', value: roleCodes.value.length },
  { key: 'direct', label: '单独授予', value: directCodes.value.length },
])

const permissionLabels = computed<Readonly<Record<string, string>>>(() => {
  const map: Record<string, string> = {}
  for (const group of catalog.groups.value) {
    for (const item of group.items) {
      map[item.code] = item.name
    }
  }
  return map
})

/** 个人资料编辑表单数据。 */
interface ProfileDraft {
  full_name: string
  email: string
  phone: string
}

/** 生成当前用户的初始资料草稿。 */
function seedProfile(): ProfileDraft {
  return {
    full_name: auth.user?.full_name ?? '',
    email: auth.user?.email ?? '',
    phone: auth.user?.phone ?? '',
  }
}

const lastSeed = ref<ProfileDraft>(seedProfile())
const profile = ref<ProfileDraft>({ ...lastSeed.value })

const isProfileDirty = computed(
  () =>
    profile.value.full_name !== lastSeed.value.full_name ||
    profile.value.email !== lastSeed.value.email ||
    profile.value.phone !== lastSeed.value.phone,
)

/** 仅在表单未修改时用最新用户资料刷新草稿。 */
function reseedIfPristine(): void {
  const pristine = !isProfileDirty.value
  lastSeed.value = seedProfile()
  if (pristine) profile.value = { ...lastSeed.value }
}

onMounted(async () => {
  await auth.syncMe()
  reseedIfPristine()
  if (auth.can(CATALOG_PERMISSIONS, 'any')) {
    void catalog.ensure()
  }
})
const passwords = ref({ current: '', next: '', confirm: '' })

const isPasswordRuleSatisfied = computed(() => {
  const next = passwords.value.next
  return (
    next.length >= MIN_PASSWORD_LENGTH &&
    /[A-Za-z]/.test(next) &&
    /\d/.test(next)
  )
})

const canSubmitPassword = computed(() => {
  const { current, next, confirm } = passwords.value
  return (
    current.length > 0 &&
    isPasswordRuleSatisfied.value &&
    confirm === next &&
    next !== current
  )
})

/** 表单提交状态与提示信息。 */
interface FormState {
  busy: boolean
  note: string | null
  ok: boolean
}

const profileState = ref<FormState>({ busy: false, note: null, ok: true })
const passwordState = ref<FormState>({ busy: false, note: null, ok: true })

/**
 * 表单内容变化后清除上一次的成功提示。
 * @param form 待监听的表单响应式引用
 * @param state 对应的表单状态引用
 */
function clearNoteOnEdit<T>(form: Ref<T>, state: Ref<FormState>): void {
  let shown = ''
  watch(
    () => [JSON.stringify(form.value), state.value.note] as const,
    ([now, note], before) => {
      if (note !== before?.[1]) {
        shown = now
        return
      }
      if (note !== null && state.value.ok && now !== shown) {
        state.value.note = null
      }
    },
  )
}

clearNoteOnEdit(profile, profileState)
clearNoteOnEdit(passwords, passwordState)

/**
 * 将请求异常转换为用户可读的中文提示。
 * @param caught 捕获到的异常对象
 * @param fallback 默认兜底文案
 */
function describe(caught: unknown, fallback: string): string {
  if (caught instanceof BizError) {
    if (caught.code === ERROR_CODES.invalidCredentials) return '当前密码不正确'
    if (caught.code === ERROR_CODES.conflict) return '该邮箱已被占用'
    if (caught.code === ERROR_CODES.validationFailed) {
      return caught.message || '输入不符合要求'
    }
    return caught.message || fallback
  }
  return fallback
}

/** 提交个人资料修改并刷新本地用户信息。 */
async function onSaveProfile(): Promise<void> {
  if (profileState.value.busy) return
  profileState.value = { busy: true, note: null, ok: true }
  const submitted: ProfileDraft = {
    full_name: profile.value.full_name,
    email: profile.value.email,
    phone: profile.value.phone,
  }
  try {
    const updated = await authApi.updateMe(submitted)
    const nextUser = auth.user ? { ...auth.user, ...updated } : updated
    auth.user = nextUser
    writeItem(STORAGE_KEYS.user, JSON.stringify(nextUser))
    lastSeed.value = submitted
    reseedIfPristine()
    profileState.value = { busy: false, note: '资料已保存', ok: true }
  } catch (caught) {
    profileState.value = {
      busy: false,
      note: describe(caught, '保存失败'),
      ok: false,
    }
  }
}

/** 校验两次新密码一致且与当前密码不同。 */
function passwordProblem(): string | null {
  const { current, next, confirm } = passwords.value
  if (next !== confirm) return '两次输入的新密码不一致'
  if (next !== '' && next === current) return '新密码不能与当前密码相同'
  return null
}

/** 校验并提交当前用户的密码修改请求。 */
async function onChangePassword(): Promise<void> {
  const problem = passwordProblem()
  if (problem !== null) {
    passwordState.value = { busy: false, note: problem, ok: false }
    return
  }
  passwordState.value = { busy: true, note: null, ok: true }
  try {
    await authApi.changeMyPassword(
      passwords.value.current,
      passwords.value.next,
    )
    passwords.value = { current: '', next: '', confirm: '' }
    passwordState.value = {
      busy: false,
      note: '密码已修改。此前登录的设备需在当前会话到期后重新登录。',
      ok: true,
    }
  } catch (caught) {
    passwordState.value = {
      busy: false,
      note: describe(caught, '修改失败'),
      ok: false,
    }
  }
}
</script>

<template>
  <AppShell title="个人资料" subtitle="身份、权限与账号设置">
    <div class="flex h-full min-h-0 flex-col gap-4 overflow-y-auto pr-1">
      <IdentityCard :user="auth.user" />

      <div class="grid gap-4 lg:grid-cols-2">
        <DtCard title="编辑资料" icon="user" class="flex min-w-0 flex-col">
          <form
            class="flex flex-1 flex-col gap-4"
            novalidate
            @submit.prevent="onSaveProfile"
          >
            <DtInput v-model="profile.full_name" label="姓名" size="sm" />
            <DtInput
              v-model="profile.email"
              label="邮箱"
              type="email"
              size="sm"
              autocomplete="email"
            />
            <DtInput v-model="profile.phone" label="手机号" size="sm" />
            <DtButton
              type="submit"
              size="sm"
              class="mt-auto self-start"
              :disabled="!isProfileDirty || profileState.busy"
              :loading="profileState.busy"
            >
              保存
            </DtButton>
            <DtNotice
              v-if="profileState.note"
              :intent="profileState.ok ? 'success' : 'danger'"
            >
              {{ profileState.note }}
            </DtNotice>
          </form>
        </DtCard>

        <DtCard title="修改密码" icon="key-round" class="flex min-w-0 flex-col">
          <form
            class="flex flex-1 flex-col gap-4"
            @submit.prevent="onChangePassword"
          >
            <DtInput
              v-model="passwords.current"
              label="当前密码"
              type="password"
              size="sm"
              autocomplete="current-password"
            />
            <DtInput
              v-model="passwords.next"
              label="新密码"
              type="password"
              size="sm"
              hint="至少 10 位，且同时包含字母与数字"
              autocomplete="new-password"
            />
            <DtInput
              v-model="passwords.confirm"
              label="确认新密码"
              type="password"
              size="sm"
              autocomplete="new-password"
            />
            <DtButton
              type="submit"
              size="sm"
              class="mt-auto self-start"
              :disabled="!canSubmitPassword || passwordState.busy"
              :loading="passwordState.busy"
            >
              修改密码
            </DtButton>
            <DtNotice
              v-if="passwordState.note"
              :intent="passwordState.ok ? 'success' : 'danger'"
            >
              {{ passwordState.note }}
            </DtNotice>
          </form>
        </DtCard>
      </div>

      <PermissionCard
        :stats="permissionStats"
        :role-name="auth.user?.role?.name ?? '—'"
        :role-codes="roleCodes"
        :direct-codes="directCodes"
        :labels="permissionLabels"
      />
    </div>
  </AppShell>
</template>
