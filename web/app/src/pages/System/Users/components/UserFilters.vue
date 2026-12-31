<script setup lang="ts">
/** @fileoverview 用户列表筛选栏，提供关键词、角色与状态筛选及查询触发。 */
import { computed } from 'vue'
import type { DtSelectOption, RoleSummary } from '@dt/contracts'
import { DtButton, DtIcon, DtInput, DtSelect } from '@dt/ui'

const props = defineProps<{
  q: string
  roleId: string
  active: string
  roles: readonly RoleSummary[]
}>()

const emit = defineEmits<{
  'update:q': [value: string]
  'update:roleId': [value: string]
  'update:active': [value: string]
  search: []
}>()

// 账号启停状态筛选选项
const STATUS_OPTIONS: readonly DtSelectOption[] = [
  { value: '', label: '全部状态' },
  { value: 'yes', label: '已启用' },
  { value: 'no', label: '已停用' },
]

const roleOptions = computed<readonly DtSelectOption[]>(() => [
  { value: '', label: '全部角色' },
  ...props.roles.map((role) => ({ value: role.id, label: role.name })),
])

/**
 * 更新角色筛选条件并触发查询。
 * @param value 选中的角色 ID，空串表示全部角色
 */
function pickRole(value: string): void {
  emit('update:roleId', value)
  emit('search')
}

/**
 * 更新启停状态筛选条件并触发查询。
 * @param value 状态筛选值，空串表示全部状态
 */
function pickActive(value: string): void {
  emit('update:active', value)
  emit('search')
}
</script>

<template>
  <DtInput
    class="w-60"
    :model-value="props.q"
    aria-label="搜索用户"
    placeholder="搜索用户名 / 邮箱 / 姓名"
    size="sm"
    @update:model-value="emit('update:q', $event)"
    @enter="emit('search')"
  >
    <template #leading><DtIcon name="search" :size="14" /></template>
  </DtInput>
  <DtSelect
    class="w-40"
    :model-value="props.roleId"
    size="sm"
    aria-label="按角色筛选"
    :options="roleOptions"
    @update:model-value="pickRole"
  />
  <DtSelect
    class="w-32"
    :model-value="props.active"
    size="sm"
    aria-label="按状态筛选"
    :options="STATUS_OPTIONS"
    @update:model-value="pickActive"
  />
  <DtButton
    variant="outline"
    size="sm"
    intent="neutral"
    icon="search"
    @click="emit('search')"
  >
    查询
  </DtButton>
</template>
