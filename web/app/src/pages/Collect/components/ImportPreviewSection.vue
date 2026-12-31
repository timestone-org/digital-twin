<script setup lang="ts">
/** @fileoverview 批量导入预检明细区，支持状态筛选、检索、异常行导出与分页预览。 */
import { computed, ref, watch } from 'vue'
import type { DtTableColumn } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtIcon,
  DtInput,
  DtPagination,
  DtTable,
  DtTag,
} from '@dt/ui'

import type {
  ErrorRow,
  ImportPreviewRow,
  ImportPreviewStatus,
} from '../scripts/useCsvPreflight'

/** 预检明细筛选分类。 */
type FilterKey = 'all' | 'new' | 'update' | 'skip' | 'issue'

const props = defineProps<{
  rows: readonly ImportPreviewRow[]
  errorRows: readonly ErrorRow[]
  createCount: number
  updateCount: number
  skipCount: number
  disabled?: boolean
}>()

const emit = defineEmits<{
  exportErrors: []
}>()

// 预检明细表列定义
const PREVIEW_COLUMNS: readonly DtTableColumn[] = [
  { key: 'line', label: '行', width: '4.5rem' },
  { key: 'status', label: '状态', width: '4.75rem' },
  { key: 'code', label: '点位编码', width: '9.5rem' },
  { key: 'name', label: '名称', width: '8.5rem' },
  { key: 'address', label: '寻址串', width: '11rem' },
  { key: 'detail', label: '预检说明' },
]

const PAGE_SIZES = [10, 20, 50, 100] as const // 分页可选条数

// 各预检状态的标签与说明
const STATUS_META: Record<
  ImportPreviewStatus,
  {
    label: string
    intent: 'success' | 'warning' | 'danger' | 'neutral'
    note: string
  }
> = {
  new: { label: '新增', intent: 'success', note: '校验通过，将新建点位' },
  update: {
    label: '更新',
    intent: 'warning',
    note: '将按编码更新非空字段，留空保留原值',
  },
  skip: { label: '跳过', intent: 'neutral', note: '已勾选跳过已有点位编码' },
  duplicate: {
    label: '重复',
    intent: 'danger',
    note: '文件内点位编码重复，请保留唯一一条',
  },
  error: { label: '异常', intent: 'danger', note: '字段校验未通过' },
}

const activeFilter = ref<FilterKey>('all')
const keyword = ref('')
const page = ref(1)
const size = ref(20)

const issueCount = computed(
  () =>
    props.rows.filter(
      (row) => row.status === 'error' || row.status === 'duplicate',
    ).length,
)

const filterTabs = computed<
  readonly { key: FilterKey; label: string; count: number }[]
>(() => [
  { key: 'all', label: '全部', count: props.rows.length },
  { key: 'new', label: '新增', count: props.createCount },
  { key: 'update', label: '更新', count: props.updateCount },
  ...(props.skipCount > 0
    ? [{ key: 'skip' as const, label: '跳过', count: props.skipCount }]
    : []),
  ...(issueCount.value > 0
    ? [{ key: 'issue' as const, label: '异常/重复', count: issueCount.value }]
    : []),
])

const filteredRows = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  return props.rows.filter((row) => {
    if (activeFilter.value === 'new' && row.status !== 'new') return false
    if (activeFilter.value === 'update' && row.status !== 'update') return false
    if (activeFilter.value === 'skip' && row.status !== 'skip') return false
    if (
      activeFilter.value === 'issue' &&
      row.status !== 'error' &&
      row.status !== 'duplicate'
    )
      return false
    if (!query) return true
    return (
      row.code.toLowerCase().includes(query) ||
      row.name.toLowerCase().includes(query) ||
      row.address.toLowerCase().includes(query) ||
      (row.error ?? '').toLowerCase().includes(query)
    )
  })
})

const pagedRows = computed(() => {
  const start = (page.value - 1) * size.value
  return filteredRows.value.slice(start, start + size.value)
})

watch(
  () => props.rows,
  () => {
    activeFilter.value = 'all'
    keyword.value = ''
    page.value = 1
  },
)

watch([activeFilter, keyword], () => {
  page.value = 1
})

/**
 * 切换当前预检明细筛选分类。
 * @param next 目标筛选分类
 */
function setFilter(next: FilterKey): void {
  activeFilter.value = next
}

/**
 * 获取预检状态对应的展示元数据。
 * @param status 预检行状态
 */
function statusMeta(status: ImportPreviewStatus) {
  return STATUS_META[status]
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1">
        <DtButton
          v-for="tab in filterTabs"
          :key="tab.key"
          size="sm"
          :variant="activeFilter === tab.key ? 'soft' : 'ghost'"
          :intent="
            tab.key === 'issue' && activeFilter === tab.key
              ? 'danger'
              : activeFilter === tab.key
                ? 'primary'
                : 'neutral'
          "
          :disabled="disabled ?? false"
          @click="setFilter(tab.key)"
        >
          {{ tab.label }}（{{ tab.count }}）
        </DtButton>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <DtInput
          v-model="keyword"
          class="w-52"
          size="sm"
          aria-label="筛选预检明细"
          placeholder="筛选编码、名称或寻址串"
          :disabled="disabled ?? false"
        >
          <template #leading><DtIcon name="search" :size="14" /></template>
        </DtInput>
        <DtButton
          v-if="errorRows.length > 0"
          variant="outline"
          size="sm"
          intent="danger"
          icon="download"
          :disabled="disabled ?? false"
          @click="emit('exportErrors')"
        >
          导出异常行 CSV
        </DtButton>
      </div>
    </div>

    <DtEmpty
      v-if="filteredRows.length === 0"
      size="inline"
      title="当前筛选条件下没有匹配的点位行"
    />

    <DtCard v-else padding="none" class="overflow-hidden">
      <div class="max-h-64 overflow-auto">
        <DtTable
          :columns="PREVIEW_COLUMNS"
          :rows="pagedRows"
          fixed-layout
          caption="批量导入预检明细"
        >
          <template #cell-line="{ row }">
            <span class="font-mono text-xs text-text-secondary">
              第 {{ row.line }} 行
            </span>
          </template>
          <template #cell-status="{ row }">
            <DtTag :intent="statusMeta(row.status).intent" size="sm">
              {{ statusMeta(row.status).label }}
            </DtTag>
          </template>
          <template #cell-code="{ row }">
            <span
              class="block truncate font-mono text-xs"
              :title="row.code || undefined"
            >
              {{ row.code || '—' }}
            </span>
          </template>
          <template #cell-name="{ row }">
            <span class="block truncate text-xs" :title="row.name || undefined">
              {{ row.name || '—' }}
            </span>
          </template>
          <template #cell-address="{ row }">
            <span
              class="block truncate font-mono text-xs"
              :title="row.address || undefined"
            >
              {{ row.address || '—' }}
            </span>
          </template>
          <template #cell-detail="{ row }">
            <span
              v-if="row.error"
              class="block whitespace-normal break-words text-xs leading-snug text-state-danger"
              :title="row.error"
            >
              {{ row.error }}
            </span>
            <span
              v-else
              class="block whitespace-normal break-words text-xs leading-snug text-text-secondary"
            >
              {{ statusMeta(row.status).note }}
              <template v-if="row.dataType || row.unit">
                （{{ row.dataType || '自动推导'
                }}{{ row.unit ? ` · ${row.unit}` : '' }}）
              </template>
            </span>
          </template>
        </DtTable>
      </div>
    </DtCard>

    <DtPagination
      v-if="filteredRows.length > 10"
      :page="page"
      :size="size"
      :total="filteredRows.length"
      :size-options="PAGE_SIZES"
      :disabled="disabled ?? false"
      aria-label="预检明细分页"
      @update:page="page = $event"
      @update:size="size = $event"
    />
  </div>
</template>
