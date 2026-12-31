<script setup lang="ts">
/** @fileoverview 报告模板列表管理、新建与导入入口页面。 */
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import {
  DtButton,
  DtDataView,
  DtIconButton,
  DtInput,
  DtTag,
  DtToolbar,
  useConfirm,
  useToast,
} from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  DtDataColumn,
  DtToolbarItem,
  ReportTemplateSummary,
} from '@dt/contracts'
import * as api from '@/api/reports'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { useAsyncList, describeError } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { useWorkspace } from '@/features/workspace/context'
import { useAuthStore } from '@/stores/auth'
import { formatDateTime } from '@/utils/datetime'
import { listEmptyState } from '@/utils/listEmpty'
import { GRANULARITIES } from '../scripts/reportDocument'

import CreateTemplateDialog from './components/CreateTemplateDialog.vue'
import ImportDialog from './components/ImportDialog.vue'

// 报告模板表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '报告名称', card: 'title' },
  { key: 'code', label: '编码', width: '13rem' },
  { key: 'granularity', label: '周期', width: '6rem' },
  { key: 'enabled', label: '状态', width: '6rem' },
  { key: 'updated', label: '最近更新', width: '11.5rem' },
  {
    key: 'actions',
    label: '操作',
    width: '5rem',
    align: 'right',
    card: 'actions',
  },
]
const keyword = ref('')
const list = useAsyncList<ReportTemplateSummary>((query) =>
  api.listReports(query.page, query.size, keyword.value.trim() || undefined),
)
const view = useViewMode('report-templates')
const router = useRouter()
const auth = useAuthStore()
const toast = useToast()
const confirm = useConfirm()
const workspace = useWorkspace()
const isOpen = ref(false)
const isImportOpen = ref(false)
const deletingIds = ref<string[]>([])
const canManage = computed(() => auth.can([PERMISSION_CODES.reportManage]))

const headerItems = computed<DtToolbarItem[]>(() => [
  {
    id: 'renders',
    label: '生成记录',
    icon: 'activity',
    priority: 1,
    group: '查看',
    minWidth: 92,
  },
  {
    id: 'schedules',
    label: '定时规则',
    icon: 'calendar',
    priority: 2,
    group: '查看',
    minWidth: 92,
  },
  ...(canManage.value
    ? [
        {
          id: 'importWord',
          label: '导入 Word',
          icon: 'upload',
          priority: 3,
          group: '管理',
          minWidth: 96,
        } satisfies DtToolbarItem,
      ]
    : []),
])

/**
 * 响应顶部工具栏操作项选择事件。
 * @param item 被选中的工具栏项
 */
function onHeaderAction(item: DtToolbarItem): void {
  if (item.id === 'renders') void router.push('/reports/renders')
  else if (item.id === 'schedules') void router.push('/reports/schedules')
  else if (item.id === 'importWord') isImportOpen.value = true
}

watch(keyword, () => void list.reloadFromFirstPage())

const emptyState = computed(() =>
  listEmptyState({
    isFiltered: keyword.value.trim() !== '',
    subject: '报告模板',
    keyword: keyword.value,
    blank: {
      title: '暂无报告模板',
      hint: '新建模板后即可编辑正文并按报告期生成 Word。',
    },
  }),
)

onMounted(() => void list.reload())

/**
 * 确认后删除指定报告模板并刷新列表。
 * @param row 目标报告模板摘要
 */
async function remove(row: ReportTemplateSummary): Promise<void> {
  if (deletingIds.value.includes(row.id)) return
  deletingIds.value = [...deletingIds.value, row.id]
  try {
    if (
      !(await confirm.ask({
        title: '删除报告模板',
        message: `将删除报告模板「${row.name}」，删除后正文与指标配置无法恢复。已有生成历史的模板不能删除。`,
        confirmText: '删除',
        danger: true,
      }))
    )
      return
    await api.deleteReport(row.id)
    workspace?.evict((tab) => tab.route.params['templateId'] === row.id)
    toast.success('报告模板已删除')
    await list.reload()
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    deletingIds.value = deletingIds.value.filter((id) => id !== row.id)
  }
}
</script>

<template>
  <AppShell title="自动报告" subtitle="模板与报告期生成 Word 文档">
    <template #actions>
      <DtToolbar
        label="自动报告操作"
        more-label="更多报告入口"
        :items="headerItems"
        @select="onHeaderAction"
      >
        <template #item-renders>
          <RouterLink v-slot="{ navigate }" to="/reports/renders" custom>
            <DtButton
              variant="ghost"
              intent="neutral"
              size="sm"
              icon="activity"
              @click="navigate"
            >
              生成记录
            </DtButton>
          </RouterLink>
        </template>
        <template #item-schedules>
          <RouterLink v-slot="{ navigate }" to="/reports/schedules" custom>
            <DtButton
              variant="ghost"
              intent="neutral"
              size="sm"
              icon="calendar"
              @click="navigate"
            >
              定时规则
            </DtButton>
          </RouterLink>
        </template>
        <template #item-importWord>
          <DtButton
            variant="ghost"
            intent="neutral"
            size="sm"
            icon="upload"
            @click="isImportOpen = true"
          >
            导入 Word
          </DtButton>
        </template>
        <template #end>
          <PermGuard :codes="[PERMISSION_CODES.reportManage]">
            <DtButton
              size="sm"
              variant="solid"
              intent="primary"
              icon="plus"
              @click="isOpen = true"
            >
              新建模板
            </DtButton>
          </PermGuard>
        </template>
      </DtToolbar>
    </template>
    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :layout="{ fixedLayout: true, minWidth: '54rem' }"
        :rows="list.items.value"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :empty="emptyState"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload"
      >
        <template #toolbar>
          <DtInput
            v-model="keyword"
            class="w-64"
            size="sm"
            type="search"
            aria-label="搜索报告模板"
            placeholder="搜索名称或编码"
          />
        </template>
        <template #summary>
          共 {{ list.total.value }} 个模板 · 本页
          {{ list.items.value.length }} 个
        </template>
        <template #cell-name="{ row }">
          <div class="min-w-0">
            <RouterLink
              class="block truncate font-medium text-accent-on-surface hover:underline"
              :title="row.name"
              :to="`/reports/templates/${row.id}`"
              >{{ row.name }}</RouterLink
            >
            <p
              v-if="row.description"
              class="m-0 truncate text-xs text-text-secondary"
              :title="row.description"
            >
              {{ row.description }}
            </p>
          </div>
        </template>
        <template #cell-code="{ row }">
          <DtTag mono size="sm" class="max-w-full" :title="row.code">
            <span class="min-w-0 truncate leading-normal">{{ row.code }}</span>
          </DtTag>
        </template>
        <template #cell-granularity="{ row }">
          <DtTag intent="info">{{
            GRANULARITIES.find((item) => item.value === row.granularity)?.label
          }}</DtTag>
        </template>
        <template #cell-enabled="{ row }">
          <DtTag :intent="row.is_enabled ? 'success' : 'neutral'">
            {{ row.is_enabled ? '已启用' : '已停用' }}
          </DtTag>
        </template>
        <template #cell-updated="{ row }">
          <span class="text-xs text-text-secondary">{{
            formatDateTime(row.updated_at)
          }}</span>
        </template>
        <template #cell-actions="{ row }">
          <PermGuard :codes="[PERMISSION_CODES.reportManage]">
            <DtIconButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              label="删除"
              :disabled="deletingIds.includes(row.id)"
              @click="remove(row)"
            />
          </PermGuard>
        </template>
      </DtDataView>
    </div>
    <ImportDialog
      v-model="isImportOpen"
      @created="router.push(`/reports/templates/${$event.id}`)"
    />
    <CreateTemplateDialog
      v-model="isOpen"
      @created="router.push(`/reports/templates/${$event.id}`)"
    />
  </AppShell>
</template>
