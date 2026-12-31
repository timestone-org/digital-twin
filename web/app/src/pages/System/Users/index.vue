<script setup lang="ts">
/** @fileoverview 用户管理页，提供用户查询、新建、编辑、启停、重置密码、改派角色与直权设置。 */
import { computed, onMounted, ref } from 'vue'
import type {
  DtDataColumn,
  DtTableSort,
  RoleSummary,
  UserListItem,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtDataView, DtTag, useConfirm, useToast, DtButton } from '@dt/ui'

import * as admin from '@/api/admin'
import { listEmptyState } from '@/utils/listEmpty'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { useAuthStore } from '@/stores/auth'
import { formatDateTime } from '@/utils/datetime'
import UserFormDialog from './components/UserFormDialog.vue'
import AssignRoleDialog from './components/AssignRoleDialog.vue'
import DirectGrantTag from './components/DirectGrantTag.vue'
import DirectPermissionsDialog from './components/DirectPermissionsDialog.vue'
import ResetPasswordDialog from './components/ResetPasswordDialog.vue'
import UserCard from './components/UserCard.vue'
import UserFilters from './components/UserFilters.vue'
import UserRowActions from './components/UserRowActions.vue'

// 用户表格列配置
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'account', label: '账号', sortable: true, card: 'title' },
  { key: 'role', label: '角色', width: '9rem' },
  { key: 'direct', label: '直权', width: '6rem' },
  { key: 'status', label: '状态', width: '7rem' },
  { key: 'lastLogin', label: '最近登录', sortable: true, width: '12rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '15rem',
    card: 'actions',
  },
]

// 表格列键到排序字段的映射
const SORT_FIELDS: Record<string, string> = {
  account: 'username',
  lastLogin: 'last_login_at',
}

const toast = useToast()
const confirm = useConfirm()
const auth = useAuthStore()

// 新建用户所需的权限码
const CREATE_USER_CODES = [
  PERMISSION_CODES.userManage,
  PERMISSION_CODES.userGrant,
]

const filters = ref({ q: '', roleId: '', active: '' })

const emptyState = computed(() =>
  listEmptyState({
    isFiltered:
      filters.value.q.trim() !== '' ||
      filters.value.roleId !== '' ||
      filters.value.active !== '',
    subject: '账号',
    keyword: filters.value.q,
    blank: {
      title: '暂无账号',
      hint: '创建账号时，请为账号分配角色。',
    },
  }),
)
const roles = ref<RoleSummary[]>([])
const view = useViewMode('system-users')
const sort = ref<DtTableSort>({ key: 'lastLogin', desc: true })

const list = useAsyncList<UserListItem>((query) => {
  const field = SORT_FIELDS[sort.value.key] ?? 'created_at'
  return admin.listUsers({
    q: filters.value.q || undefined,
    role_id: filters.value.roleId || undefined,
    is_active:
      filters.value.active === '' ? undefined : filters.value.active === 'yes',
    ...query,
    sort: `${sort.value.desc ? '-' : ''}${field}`,
  })
})

const editing = ref<UserListItem | null>(null)
const formOpen = ref(false)
const canOpenForm = computed(() =>
  auth.can(
    editing.value === null ? CREATE_USER_CODES : [PERMISSION_CODES.userManage],
  ),
)
const roleDialogFor = ref<UserListItem | null>(null)
const permDialogFor = ref<UserListItem | null>(null)
const resetDialogFor = ref<UserListItem | null>(null)
const mutating = ref(false)

/** 加载可选角色列表。 */
async function loadRoles(): Promise<void> {
  try {
    roles.value = (await admin.listRoles({ size: 200 })).items
  } catch (caught) {
    roles.value = []
    toast.error(`角色列表加载失败：${describeError(caught)}`)
  }
}

/** 打开新建用户弹窗。 */
function openCreate(): void {
  editing.value = null
  formOpen.value = true
}

/**
 * 打开编辑用户资料弹窗。
 * @param user 待编辑的用户
 */
function openEdit(user: UserListItem): void {
  editing.value = user
  formOpen.value = true
}

/**
 * 更新排序条件并从第一页重新加载用户列表。
 * @param next 新的排序状态
 */
async function onSort(next: DtTableSort): Promise<void> {
  sort.value = next
  await list.reloadFromFirstPage()
}

/**
 * 在写操作完成后提示成功消息并刷新列表。
 * @param message 操作成功的提示文案
 */
async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await list.reload()
}

/**
 * 切换用户启停状态，停用前进行二次确认。
 * @param user 目标用户
 */
async function toggleActive(user: UserListItem): Promise<void> {
  if (mutating.value) return
  if (user.is_active) {
    const ok = await confirm.ask({
      title: '停用账号',
      message: `停用后，「${user.username}」无法登录或续期。重新启用后需要重新登录才能开启新会话。`,
      confirmText: '停用',
      danger: true,
    })
    if (!ok) return
  }
  mutating.value = true
  try {
    await admin.setUserActive(user.id, !user.is_active)
    await afterWrite(user.is_active ? '账号已停用' : '账号已启用')
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    mutating.value = false
  }
}

/**
 * 二次确认后删除指定用户。
 * @param user 待删除的用户
 */
async function removeUser(user: UserListItem): Promise<void> {
  if (mutating.value) return
  const ok = await confirm.ask({
    title: '删除用户',
    message: `将删除账号「${user.username}」及其全部直权，且不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  mutating.value = true
  try {
    await admin.deleteUser(user.id)
    await afterWrite('用户已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    mutating.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadRoles(), list.reload()])
})
</script>

<template>
  <AppShell title="用户管理" subtitle="账号、角色与直权">
    <template #actions>
      <PermGuard :codes="CREATE_USER_CODES">
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="openCreate"
        >
          新建用户
        </DtButton>
        <template #fallback>
          <DtTag size="sm">创建账号需要用户管理和授权权限</DtTag>
        </template>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="list.items.value"
        :loading="list.loading.value"
        :error="list.error.value"
        :sort="sort"
        :pagination="list.pager.value"
        :layout="{
          fixedLayout: true,
          minWidth: '63.5rem',
          cardColumns: 3,
          cardMinWidth: '19rem',
        }"
        :empty="emptyState"
        @update:sort="onSort"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload()"
      >
        <template #toolbar>
          <UserFilters
            v-model:q="filters.q"
            v-model:role-id="filters.roleId"
            v-model:active="filters.active"
            :roles="roles"
            @search="list.reloadFromFirstPage()"
          />
        </template>

        <template #summary>共 {{ list.total.value }} 个账号</template>

        <template #cell-account="{ row }">
          <p class="m-0 truncate text-text-primary" :title="row.username">
            {{ row.username }}
          </p>
          <p
            class="m-0 truncate text-2xs text-text-disabled"
            :title="`${row.full_name || '—'} · ${row.email}`"
          >
            {{ row.full_name || '—' }} · {{ row.email }}
          </p>
        </template>

        <template #cell-role="{ row }">
          <DtTag
            class="max-w-full"
            :title="row.role.name"
            :intent="row.role.is_builtin ? 'primary' : 'neutral'"
          >
            <span class="min-w-0 truncate">{{ row.role.name }}</span>
          </DtTag>
        </template>

        <template #cell-direct="{ row }">
          <DirectGrantTag :count="row.direct_permission_count" />
        </template>

        <template #cell-status="{ row }">
          <DtTag :intent="row.is_active ? 'success' : 'danger'">
            {{ row.is_active ? '已启用' : '已停用' }}
          </DtTag>
        </template>

        <template #cell-lastLogin="{ row }">
          {{ formatDateTime(row.last_login_at, '从未登录') }}
        </template>

        <template #cell-actions="{ row }">
          <UserRowActions
            :user="row"
            @edit="openEdit"
            @toggle-active="toggleActive"
            @reset-password="resetDialogFor = $event"
            @assign-role="roleDialogFor = $event"
            @set-permissions="permDialogFor = $event"
            @remove="removeUser"
          />
        </template>

        <template #card="{ row }">
          <UserCard
            :user="row"
            @edit="openEdit"
            @toggle-active="toggleActive"
            @reset-password="resetDialogFor = $event"
            @assign-role="roleDialogFor = $event"
            @set-permissions="permDialogFor = $event"
            @remove="removeUser"
          />
        </template>
      </DtDataView>
    </div>

    <UserFormDialog
      v-if="canOpenForm"
      v-model="formOpen"
      :user="editing"
      :roles="roles"
      @saved="afterWrite($event)"
    />
    <AssignRoleDialog
      :user="roleDialogFor"
      :roles="roles"
      @close="roleDialogFor = null"
      @saved="afterWrite($event)"
    />
    <DirectPermissionsDialog
      :user="permDialogFor"
      @close="permDialogFor = null"
      @saved="afterWrite($event)"
    />
    <ResetPasswordDialog
      :user="resetDialogFor"
      @close="resetDialogFor = null"
      @saved="afterWrite($event)"
    />
  </AppShell>
</template>
