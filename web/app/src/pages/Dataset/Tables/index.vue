<script setup lang="ts">
/**
 * @fileoverview 数据台账列表页，提供台账检索、新建、编辑与删除入口。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import type { DatasetTableSummary, DtDataColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIcon,
  DtInput,
  DtNotice,
  DtTag,
  type DtPaginationState,
} from '@dt/ui'

import * as dataset from '@/api/dataset'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell, PageWarning } from '@/components/layout'
import { useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { formatDateTime } from '@/utils/datetime'
import { listEmptyState } from '@/utils/listEmpty'
import TableFormDialog from './components/TableFormDialog.vue'
import TableRowActions from './components/TableRowActions.vue'
import { collectSummary } from '../scripts/collectSummary'
import { useDatasetSwitches } from './scripts/useDatasetSwitches'
import { matchesKeyword, retentionLabel } from './scripts/tableView'
import { useTableOps } from './scripts/useTableOps'

// 台账列表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '名称', card: 'title' },
  { key: 'code', label: '编码', width: '14.5rem', card: 'meta' },
  { key: 'collect', label: '取数方式', width: '9.5rem' },
  { key: 'column_count', label: '列数', width: '4rem', align: 'right' },
  { key: 'retention', label: '保留期', width: '6rem' },
  { key: 'status', label: '状态', width: '4.5rem' },
  { key: 'created_at', label: '创建时间', width: '10rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '7rem',
    card: 'actions',
  },
]

// 空列表默认提示文案
const BLANK_EMPTY = {
  title: '暂无台账',
  hint: '创建台账后，可配置人工录入、点位历史汇总或公式计算列。',
}

const PAGE_SIZE = 200 // 单次拉取台账上限条数
const DEFAULT_VIEW_SIZE = 20 // 默认每页展示条数

const view = useViewMode('dataset-tables')
const keyword = ref('')
const currentPage = ref(1)
const pageSize = ref(DEFAULT_VIEW_SIZE)
const switches = useDatasetSwitches()

const list = useAsyncList<DatasetTableSummary>(
  (query) => dataset.listDatasetTables(query),
  PAGE_SIZE,
)
const ops = useTableOps(() => list.reload())

const visible = computed(() =>
  list.items.value.filter((table) => matchesKeyword(table, keyword.value)),
)

const totalPages = computed(() =>
  Math.max(1, Math.ceil(visible.value.length / pageSize.value)),
)
const safePage = computed(() =>
  Math.min(Math.max(currentPage.value, 1), totalPages.value),
)
const pagedRows = computed(() => {
  const start = (safePage.value - 1) * pageSize.value
  return visible.value.slice(start, start + pageSize.value)
})
const pagination = computed<DtPaginationState>(() => ({
  page: safePage.value,
  size: pageSize.value,
  total: visible.value.length,
}))

/**
 * 切换每页展示条数并回到第一页。
 * @param next 新的每页条数
 */
function onPageSizeChange(next: number): void {
  pageSize.value = next
  currentPage.value = 1
}

watch(keyword, () => {
  currentPage.value = 1
})

const missing = computed(() =>
  Math.max(list.total.value - list.items.value.length, 0),
)

const emptyState = computed(() =>
  listEmptyState({
    isFiltered: keyword.value.trim() !== '',
    subject: '台账',
    keyword: keyword.value,
    blank: BLANK_EMPTY,
  }),
)

const stalled = computed(
  () =>
    switches.collectEnabled.value === false &&
    visible.value.some((table) => table.collect_mode === 'aggregate'),
)

onMounted(() => {
  void list.reload()
  void switches.load()
})
</script>

<template>
  <AppShell title="数据台账" subtitle="自定义表结构 · 人工录入 / 点位汇总">
    <template #actions>
      <DtButton
        v-if="switches.error.value"
        size="sm"
        variant="ghost"
        icon="refresh-cw"
        :disabled="switches.isLoading.value"
        data-test="retry-dataset-switches"
        @click="switches.load()"
      >
        重试读取
      </DtButton>
      <DtNotice v-else-if="switches.isLoading.value" intent="info">
        正在读取运行开关状态…
      </DtNotice>
      <PermGuard :codes="[PERMISSION_CODES.datasetManage]" explain>
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="ops.openCreate"
        >
          新建台账
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <PageWarning
        v-if="switches.error.value !== ''"
        title="运行开关状态未知"
        :message="switches.error.value"
      />

      <PageWarning
        v-if="missing > 0"
        title="台账列表不完整"
        :message="`有 ${missing} 张台账未加载，搜索范围仅限已加载的 ${list.items.value.length} 张。`"
      />

      <PageWarning
        v-if="stalled"
        title="台账自动采集已停止"
        message="台账采集总开关当前是关的，按周期汇总的台账不会出新行。请在「系统管理 → 运行参数」中开启，关闭期间的数据需要在详情页手动回填。"
      />

      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="pagedRows"
        :loading="list.loading.value"
        :error="list.error.value"
        :empty="emptyState"
        :pagination="pagination"
        :layout="{
          minWidth: '62rem',
          fixedLayout: true,
          cardColumns: 3,
          cardMinWidth: '20rem',
        }"
        @update:page="currentPage = $event"
        @update:size="onPageSizeChange"
        @retry="list.reload()"
      >
        <template #toolbar>
          <DtInput
            v-model="keyword"
            class="w-72"
            size="sm"
            type="search"
            placeholder="搜索名称或编码"
            aria-label="搜索台账"
          >
            <template #leading><DtIcon name="search" :size="14" /></template>
          </DtInput>
        </template>

        <template #summary>
          共 {{ visible.length }} 张 · 本页 {{ pagedRows.length }} 张
        </template>

        <template #cell-name="{ row }">
          <div class="min-w-0">
            <RouterLink
              :to="`/datasets/${row.id}`"
              class="block truncate rounded-sm font-medium text-accent-on-surface transition-colors hover:underline"
              :title="row.name"
            >
              {{ row.name }}
            </RouterLink>
            <p
              v-if="row.description"
              class="truncate text-xs text-text-secondary"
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

        <template #cell-collect="{ row }">
          <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            <span
              class="max-w-full truncate text-text-secondary"
              :title="collectSummary(row).hint"
            >
              {{ collectSummary(row).label }}
            </span>
            <DtTag
              v-if="
                row.collect_mode === 'aggregate' &&
                switches.collectEnabled.value !== true
              "
              size="sm"
              :intent="
                switches.collectEnabled.value === false ? 'warning' : 'neutral'
              "
              :title="
                switches.collectEnabled.value === false
                  ? '台账采集总开关已关闭，当前台账不会自动生成新记录。'
                  : '尚未取得采集总开关的有效值'
              "
            >
              {{
                switches.collectEnabled.value === false
                  ? '未生效'
                  : '采集状态未知'
              }}
            </DtTag>
          </div>
        </template>

        <template #cell-column_count="{ row }">
          <RouterLink
            v-if="row.column_count === 0"
            :to="`/datasets/${row.id}/columns`"
            class="text-state-warning transition-colors hover:underline"
            title="当前台账暂无数据列，点击配置"
          >
            未配列
          </RouterLink>
          <template v-else>{{ row.column_count }}</template>
        </template>

        <template #cell-retention="{ row }">
          {{ retentionLabel(row.retention_days) }}
          <span
            v-if="
              row.retention_days !== null &&
              switches.retentionEnabled.value !== true
            "
            class="text-xs text-text-disabled"
            :class="{ block: switches.retentionEnabled.value === null }"
            :title="
              switches.retentionEnabled.value === false
                ? '保留期清理总开关是关的，过期的行不会被删'
                : '尚未取得保留期清理总开关的有效值'
            "
          >
            {{
              switches.retentionEnabled.value === false
                ? '未清理'
                : '清理状态未知'
            }}
          </span>
        </template>

        <template #cell-status="{ row }">
          <DtTag size="sm" :intent="row.is_enabled ? 'success' : 'neutral'">
            {{ row.is_enabled ? '启用' : '停用' }}
          </DtTag>
        </template>

        <template #cell-created_at="{ row }">
          {{ formatDateTime(row.created_at) }}
        </template>

        <template #cell-actions="{ row }">
          <TableRowActions
            :table="row"
            @edit="ops.openEdit($event)"
            @remove="ops.removeTable($event)"
          />
        </template>
      </DtDataView>
    </div>

    <TableFormDialog
      v-model="ops.isFormOpen.value"
      :table="ops.editing.value"
      @saved="(message, createdId) => ops.afterSaved(message, createdId)"
    />
  </AppShell>
</template>
