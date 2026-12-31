<script setup lang="ts">
/**
 * @fileoverview 角色管理页面，提供角色列表展示以及新建、编辑、克隆、删除和权限配置入口。
 */
import { computed, onMounted, ref } from 'vue'
import type { DtDataColumn, RoleSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtDataView, DtTag, useConfirm, useToast, DtButton } from '@dt/ui'

import * as admin from '@/api/admin'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { useAuthStore } from '@/stores/auth'
import CodeChips from '../components/CodeChips.vue'
import { sortCodes } from '../scripts/codes'
import { suggestCloneName } from './scripts/cloneName'
import type { RoleFormTask } from './scripts/roleFormTask'
import RoleCard from './components/RoleCard.vue'
import RoleCodesViewDialog from './components/RoleCodesViewDialog.vue'
import RoleFormDialog from './components/RoleFormDialog.vue'
import RolePermissionsDialog from './components/RolePermissionsDialog.vue'
import RoleRowActions from './components/RoleRowActions.vue'

// 角色列表表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '角色', width: '12rem', card: 'title' },
  { key: 'description', label: '描述', card: 'meta' },
  { key: 'permissions', label: '权限码' },
  { key: 'users', label: '账号数', width: '6rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '11rem',
    card: 'actions',
  },
]

const toast = useToast()
const confirm = useConfirm()
const auth = useAuthStore()

const view = useViewMode('system-roles', 'card')
const list = useAsyncList<RoleSummary>((query) => admin.listRoles(query))

const formTask = ref<RoleFormTask | null>(null)
const codesFor = ref<RoleSummary | null>(null)
const mutating = ref(false)

const existingNames = computed(() => list.items.value.map((row) => row.name))

const codesEditable = computed(
  () =>
    codesFor.value !== null &&
    !codesFor.value.is_builtin &&
    auth.can([PERMISSION_CODES.roleManage]),
)

/** 打开新建角色表单。 */
function openCreate(): void {
  formTask.value = { mode: 'create', name: '', description: '', codes: [] }
}

/**
 * 打开指定角色的编辑表单。
 * @param role 待编辑的角色
 */
function openEdit(role: RoleSummary): void {
  formTask.value = { mode: 'edit', role }
}

/**
 * 以指定角色为模板打开新建角色表单。
 * @param role 作为模板的角色
 */
function openClone(role: RoleSummary): void {
  formTask.value = {
    mode: 'create',
    name: suggestCloneName(role.name, existingNames.value),
    description: role.description ?? '',
    codes: role.permissions,
    seededFrom: role.name,
  }
}

/**
 * 提示操作结果并刷新角色列表。
 * @param message 操作成功提示语
 */
async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await list.reload()
}

/**
 * 确认并删除指定角色。
 * @param role 待删除的角色
 */
async function removeRole(role: RoleSummary): Promise<void> {
  if (mutating.value) return
  if (role.user_count > 0) {
    toast.warning(
      `角色「${role.name}」仍关联 ${role.user_count} 个账号。` +
        '请先将这些账号改派至其他角色，再删除当前角色。',
    )
    return
  }
  const ok = await confirm.ask({
    title: '删除角色',
    message: `将删除角色「${role.name}」，且不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  mutating.value = true
  try {
    await admin.deleteRole(role.id)
    await afterWrite('角色已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    mutating.value = false
  }
}

onMounted(() => {
  void list.reload()
})
</script>

<template>
  <AppShell title="角色管理" subtitle="角色与权限码配置">
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.roleManage]" explain>
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="openCreate"
        >
          新建角色
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="list.items.value"
        :empty="{
          title: '暂无角色',
          hint: '创建角色后，可为该角色分配权限码。',
        }"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :layout="{
          fixedLayout: true,
          minWidth: '52rem',
          cardColumns: 3,
          cardMinWidth: '20rem',
        }"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload()"
      >
        <template #summary>共 {{ list.total.value }} 个角色</template>

        <template #card="{ row }">
          <RoleCard
            :role="row"
            @codes="codesFor = $event"
            @clone="openClone($event)"
            @edit="openEdit($event)"
            @remove="removeRole($event)"
          />
        </template>

        <template #cell-name="{ row }">
          <span class="flex items-center gap-1.5">
            <span class="min-w-0 truncate" :title="row.name">{{
              row.name
            }}</span>
            <DtTag v-if="row.is_builtin" class="shrink-0" intent="primary"
              >内置</DtTag
            >
          </span>
        </template>

        <template #cell-description="{ row }">
          {{ row.description || '未填写描述' }}
        </template>

        <template #cell-permissions="{ row }">
          <CodeChips
            :codes="sortCodes(row.permissions)"
            empty="尚未配置权限码"
          />
        </template>

        <template #cell-users="{ row }">{{ row.user_count }}</template>

        <template #cell-actions="{ row }">
          <RoleRowActions
            :role="row"
            @codes="codesFor = $event"
            @clone="openClone($event)"
            @edit="openEdit($event)"
            @remove="removeRole($event)"
          />
        </template>
      </DtDataView>
    </div>

    <RoleFormDialog
      :task="formTask"
      @close="formTask = null"
      @saved="afterWrite($event)"
    />
    <RolePermissionsDialog
      :role="codesEditable ? codesFor : null"
      @close="codesFor = null"
      @saved="afterWrite($event)"
    />
    <RoleCodesViewDialog
      :role="codesEditable ? null : codesFor"
      @close="codesFor = null"
      @clone="openClone($event)"
    />
  </AppShell>
</template>
