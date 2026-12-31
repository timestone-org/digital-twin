<script setup lang="ts">
/** @fileoverview 路由规则管理页面，支持规则筛选、查看、匹配测试与增删改启停操作。 */
import { computed, onMounted, ref } from 'vue'
import type { DtDataColumn, DtSelectOption, RouteRule } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIcon,
  DtInput,
  DtNotice,
  DtSelect,
  useConfirm,
  useToast,
} from '@dt/ui'

import * as admin from '@/api/admin'
import { listEmptyState } from '@/utils/listEmpty'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import MethodTag from './components/MethodTag.vue'
import RuleBadges from './components/RuleBadges.vue'
import RuleCard from './components/RuleCard.vue'
import RuleCodes from './components/RuleCodes.vue'
import RuleFormDialog from './components/RuleFormDialog.vue'
import RuleMatcher from './components/RuleMatcher.vue'
import RulePattern from './components/RulePattern.vue'
import RuleRowActions from './components/RuleRowActions.vue'

// 表格与卡片视图列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'priority', label: '优先级', width: '5rem' },
  { key: 'method', label: '方法', width: '6rem', card: 'meta' },
  { key: 'pattern', label: '路径模式', card: 'title' },
  { key: 'codes', label: '权限码' },
  { key: 'status', label: '状态', width: '9rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '9rem',
    card: 'actions',
  },
]

// HTTP 方法筛选选项
const METHOD_OPTIONS: readonly DtSelectOption[] = [
  { value: '', label: '全部方法' },
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
  { value: 'PUT', label: 'PUT' },
  { value: 'PATCH', label: 'PATCH' },
  { value: 'DELETE', label: 'DELETE' },
  { value: '*', label: '* (全部)' },
]

// 启停状态筛选选项
const STATUS_OPTIONS: readonly DtSelectOption[] = [
  { value: 'all', label: '全部状态' },
  { value: 'enabled', label: '已启用' },
  { value: 'disabled', label: '已停用' },
]

// 规则来源筛选选项
const ORIGIN_OPTIONS: readonly DtSelectOption[] = [
  { value: 'all', label: '全部来源' },
  { value: 'builtin', label: '内置规则' },
  { value: 'custom', label: '自定义规则' },
]

const toast = useToast()
const confirm = useConfirm()

const keyword = ref('')
const methodFilter = ref('')
const statusFilter = ref<'all' | 'enabled' | 'disabled'>('all')
const originFilter = ref<'all' | 'builtin' | 'custom'>('all')

const hasPageFilters = computed(
  () => methodFilter.value !== '' || originFilter.value !== 'all',
)
const hasAnyFilter = computed(
  () =>
    keyword.value.trim() !== '' ||
    statusFilter.value !== 'all' ||
    hasPageFilters.value,
)

const view = useViewMode('system-route-rules')

const list = useAsyncList<RouteRule>((query) =>
  admin.listRouteRules({
    q: keyword.value || undefined,
    is_enabled:
      statusFilter.value === 'all'
        ? undefined
        : statusFilter.value === 'enabled',
    ...query,
  }),
)

const emptyState = computed(() => {
  if (
    hasPageFilters.value &&
    list.items.value.length > 0 &&
    list.total.value > list.items.value.length
  ) {
    return {
      title: '当前页无匹配规则',
      hint: '方法与来源筛选仅作用于当前页，可翻页查看或调整筛选条件。',
    }
  }
  return listEmptyState({
    isFiltered: hasAnyFilter.value,
    subject: '规则',
    keyword: keyword.value,
    blank: {
      title: '暂无路由规则',
      hint: '路由规则用于确定网关检查请求权限的顺序和条件。',
    },
  })
})

const filteredItems = computed(() => {
  if (!hasPageFilters.value) return list.items.value
  return list.items.value.filter((rule) => {
    if (methodFilter.value !== '' && rule.http_method !== methodFilter.value) {
      return false
    }
    if (originFilter.value === 'builtin' && !rule.is_builtin) return false
    if (originFilter.value === 'custom' && rule.is_builtin) return false
    return true
  })
})

/**
 * 设置启停状态筛选条件并刷新列表。
 * @param value 目标状态筛选值
 */
function setStatusFilter(value: string): void {
  if (value !== 'all' && value !== 'enabled' && value !== 'disabled') return
  statusFilter.value = value
  void list.reloadFromFirstPage()
}

/**
 * 设置规则来源筛选条件。
 * @param value 目标来源筛选值
 */
function setOriginFilter(value: string): void {
  if (value !== 'all' && value !== 'builtin' && value !== 'custom') return
  originFilter.value = value
}

/** 清空全部筛选条件并按需重新加载列表。 */
function resetFilters(): void {
  const shouldReload =
    keyword.value.trim() !== '' || statusFilter.value !== 'all'
  keyword.value = ''
  methodFilter.value = ''
  statusFilter.value = 'all'
  originFilter.value = 'all'
  if (shouldReload) void list.reloadFromFirstPage()
}

const editing = ref<RouteRule | null>(null)
const formOpen = ref(false)
const mutating = ref(false)

/** 打开新增路由规则弹窗。 */
function openCreate(): void {
  editing.value = null
  formOpen.value = true
}

/**
 * 打开编辑指定路由规则的弹窗。
 * @param rule 待编辑的路由规则
 */
function openEdit(rule: RouteRule): void {
  editing.value = rule
  formOpen.value = true
}

/**
 * 显示操作成功提示并刷新规则列表。
 * @param message 成功提示文案
 */
async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await list.reload()
}

/**
 * 经用户确认后删除指定路由规则。
 * @param rule 待删除的路由规则
 */
async function removeRule(rule: RouteRule): Promise<void> {
  if (mutating.value) return
  const ok = await confirm.ask({
    title: '删除路由规则',
    message: `删除「${rule.http_method} ${rule.path_pattern}」后，将改用下一条匹配的启用规则。若无规则匹配，请求将被拒绝。此更改会影响相关路径的访问权限。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  mutating.value = true
  try {
    await admin.deleteRouteRule(rule.id)
    await afterWrite('规则已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    mutating.value = false
  }
}

/**
 * 计算当前页指定规则在全局列表中的顺序号。
 * @param index 当前页内的规则下标
 */
function orderOf(index: number): number {
  const pager = list.pager.value
  return (pager.page - 1) * pager.size + index + 1
}

/**
 * 经用户确认后切换指定路由规则的启用状态。
 * @param rule 待切换状态的路由规则
 */
async function toggleEnabled(rule: RouteRule): Promise<void> {
  if (mutating.value) return
  const ok = await confirm.ask({
    title: rule.is_enabled ? '停用规则' : '启用规则',
    message: `${rule.http_method} ${rule.path_pattern} 将${
      rule.is_enabled ? '不再参与' : '重新参与'
    }网关权限判定。更改将影响所有匹配该路径和方法的请求。`,
    confirmText: rule.is_enabled ? '停用' : '启用',
    danger: rule.is_enabled,
  })
  if (!ok) return
  mutating.value = true
  try {
    await admin.updateRouteRule(rule.id, { is_enabled: !rule.is_enabled })
    await afterWrite(rule.is_enabled ? '规则已停用' : '规则已启用')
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
  <AppShell title="路由规则" subtitle="网关访问控制规则 · 按匹配顺序排列">
    <template #actions>
      <div class="flex items-center gap-2">
        <RuleMatcher />
        <PermGuard :codes="[PERMISSION_CODES.routeRuleManage]" explain>
          <DtButton
            size="sm"
            variant="solid"
            intent="primary"
            icon="plus"
            @click="openCreate"
          >
            新增规则
          </DtButton>
        </PermGuard>
      </div>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtNotice intent="info" icon="alert-circle">
        网关按列表顺序匹配已启用的规则。首条匹配规则决定访问权限，即使权限不足，也不会继续匹配后续规则。
      </DtNotice>

      <DtDataView
        v-model:view="view"
        :empty="emptyState"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="filteredItems"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :layout="{
          fixedLayout: true,
          minWidth: '60rem',
          cardColumns: 3,
          cardMinWidth: '22rem',
        }"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload()"
      >
        <template #toolbar>
          <DtInput
            v-model="keyword"
            class="w-64"
            size="sm"
            aria-label="搜索路径模式"
            placeholder="搜索路径模式或权限码"
            data-test="route-rules-search"
            @enter="list.reloadFromFirstPage()"
          >
            <template #leading><DtIcon name="search" :size="14" /></template>
          </DtInput>
          <DtButton
            variant="outline"
            size="sm"
            intent="neutral"
            icon="search"
            @click="list.reloadFromFirstPage()"
          >
            查询
          </DtButton>
          <DtSelect
            :model-value="statusFilter"
            size="sm"
            aria-label="按启停状态筛选"
            :options="STATUS_OPTIONS"
            data-test="route-rules-status"
            @update:model-value="setStatusFilter"
          />
          <DtSelect
            v-model="methodFilter"
            size="sm"
            aria-label="按 HTTP 方法筛选"
            :options="METHOD_OPTIONS"
            data-test="route-rules-method"
          />
          <DtSelect
            :model-value="originFilter"
            size="sm"
            aria-label="按规则来源筛选"
            :options="ORIGIN_OPTIONS"
            data-test="route-rules-origin"
            @update:model-value="setOriginFilter"
          />
          <DtButton
            v-if="hasAnyFilter"
            variant="ghost"
            size="sm"
            intent="neutral"
            data-test="route-rules-reset"
            @click="resetFilters"
          >
            重置筛选
          </DtButton>
        </template>

        <template #summary>
          <template v-if="hasPageFilters">
            本页匹配 {{ filteredItems.length }} /
            {{ list.items.value.length }} 条 · 共 {{ list.total.value }} 条
          </template>
          <template v-else>共 {{ list.total.value }} 条</template>
        </template>

        <template #cell-priority="{ row }">
          <span class="font-mono text-accent-secondary">{{
            row.priority
          }}</span>
        </template>

        <template #cell-method="{ row }">
          <MethodTag :method="row.http_method" />
        </template>

        <template #cell-pattern="{ row }">
          <RulePattern class="block" :rule="row" />
          <p
            v-if="row.description"
            class="m-0 mt-1 line-clamp-2 text-2xs text-text-disabled"
            :title="row.description"
          >
            {{ row.description }}
          </p>
        </template>

        <template #cell-codes="{ row }">
          <RuleCodes :codes="row.permission_codes" :mode="row.match_mode" />
        </template>

        <template #cell-status="{ row }">
          <RuleBadges :rule="row" />
        </template>

        <template #cell-actions="{ row }">
          <RuleRowActions
            :rule="row"
            @edit="openEdit"
            @toggle-enabled="toggleEnabled"
            @remove="removeRule"
          />
        </template>

        <template #card="{ row, index }">
          <RuleCard
            :rule="row"
            :order="orderOf(index)"
            @edit="openEdit"
            @toggle-enabled="toggleEnabled"
            @remove="removeRule"
          />
        </template>
      </DtDataView>
    </div>

    <RuleFormDialog
      v-model="formOpen"
      :rule="editing"
      @saved="afterWrite($event)"
    />
  </AppShell>
</template>
