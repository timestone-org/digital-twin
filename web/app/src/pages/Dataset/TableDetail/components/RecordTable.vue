<script setup lang="ts">
/** @fileoverview 展示台账动态数据列、固定首尾列、列显隐筛选与游标分页。 */
import { computed, ref, watch } from 'vue'
import type { DatasetColumn, DtDataColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtPagination,
} from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import RecordCell from './RecordCell.vue'
import { sampleMedians, type RecordRow } from '../scripts/recordView'

// 表格固定前置列
const LEAD_COLUMNS: readonly DtDataColumn[] = [
  {
    key: 'ts',
    label: '数据时间',
    width: '12rem',
    card: 'title',
    sticky: 'start',
  },
]

// 表格固定后置列
const TAIL_COLUMNS: readonly DtDataColumn[] = [
  { key: 'author', label: '录入者', width: '8rem', card: 'meta' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '6rem',
    card: 'actions',
    sticky: 'end',
  },
]

// 空状态文案配置
const EMPTY = {
  title: '当前台账暂无记录',
  hint: '点击「录入数据」可添加记录，公式列将在保存时自动计算。自动采集的台账在首个采集周期结束后生成记录。',
}

const VALUE_PREFIX = 'value:' // 动态列键名前缀
const WIDE_COLUMN_THRESHOLD = 6 // 启用列显隐筛选的列数阈值
const DATA_COL_REM = 9 // 单个动态数据列宽度（rem）
const FIXED_COLS_REM = 26 // 固定列总宽度（rem）
const MIN_TABLE_REM = 60 // 表格最小总宽度（rem）

const props = defineProps<{
  rows: readonly RecordRow[]
  columns: readonly DatasetColumn[]
  loading: boolean
  error: string | null
  /** 当前页码（从 1 起算）。 */
  page: number
  size: number
  hasNext: boolean
  /** 是否禁用行内操作。 */
  busy: boolean
}>()

const emit = defineEmits<{
  'update:page': [page: number]
  'update:size': [size: number]
  retry: []
  edit: [row: RecordRow]
  remove: [row: RecordRow]
  revoke: [column: DatasetColumn, row: RecordRow]
}>()

const pickerOpen = ref(false)
const columnQuery = ref('')
const hiddenKeys = ref<Set<string>>(new Set())

watch(
  () => props.columns.map((column) => column.key).join('\0'),
  () => {
    const valid = new Set(props.columns.map((column) => column.key))
    const next = new Set<string>()
    for (const key of hiddenKeys.value) {
      if (valid.has(key)) next.add(key)
    }
    hiddenKeys.value = next
  },
)

const showColumnPicker = computed(
  () => props.columns.length > WIDE_COLUMN_THRESHOLD,
)

const visibleColumns = computed(() =>
  props.columns.filter((column) => !hiddenKeys.value.has(column.key)),
)

const pickerColumns = computed(() => {
  const q = columnQuery.value.trim().toLowerCase()
  if (q === '') return props.columns
  return props.columns.filter(
    (column) =>
      column.name.toLowerCase().includes(q) ||
      column.key.toLowerCase().includes(q),
  )
})

/**
 * 切换指定列的显示状态。
 * @param key 列标识
 * @param visible 是否显示
 */
function toggleColumn(key: string, visible: boolean): void {
  const next = new Set(hiddenKeys.value)
  if (visible) next.delete(key)
  else next.add(key)
  hiddenKeys.value = next
}

/** 恢复显示全部列。 */
function showAllColumns(): void {
  hiddenKeys.value = new Set()
}

/**
 * 仅显示前指定数量的列。
 * @param limit 保留显示的列数
 */
function showFirstColumns(limit: number): void {
  const next = new Set<string>()
  props.columns.slice(limit).forEach((column) => {
    next.add(column.key)
  })
  hiddenKeys.value = next
}

/**
 * 生成动态列在表格中的键名。
 * @param key 列标识
 */
function valueKey(key: string): string {
  return `${VALUE_PREFIX}${key}`
}

/**
 * 生成动态列对应的单元格插槽名。
 * @param key 列标识
 */
function cellSlot(key: string): `cell-${string}` {
  return `cell-${valueKey(key)}`
}

/**
 * 生成包含单位的表头标题。
 * @param column 列定义
 */
function headerOf(column: DatasetColumn): string {
  return column.unit === null || column.unit === ''
    ? column.name
    : `${column.name}（${column.unit}）`
}

const tableColumns = computed<DtDataColumn[]>(() => [
  ...LEAD_COLUMNS,
  ...visibleColumns.value.map((column) => ({
    key: valueKey(column.key),
    label: headerOf(column),
    width: `${DATA_COL_REM}rem`,
    ...(column.data_type === 'number' ? { align: 'right' as const } : {}),
  })),
  ...TAIL_COLUMNS,
])

const tableMinWidth = computed(
  () =>
    `${Math.max(MIN_TABLE_REM, FIXED_COLS_REM + visibleColumns.value.length * DATA_COL_REM)}rem`,
)

const medians = computed(() => sampleMedians(props.columns, props.rows))
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2">
    <DtDataView
      class="min-h-0 flex-1"
      view="table"
      :columns="tableColumns"
      :rows="props.rows"
      :loading="props.loading"
      :error="props.error"
      :empty="EMPTY"
      :layout="{ toggle: false, minWidth: tableMinWidth, fixedLayout: true }"
      @retry="emit('retry')"
    >
      <template v-if="showColumnPicker" #toolbar>
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <DtButton
              size="sm"
              :variant="hiddenKeys.size > 0 ? 'soft' : 'outline'"
              :intent="hiddenKeys.size > 0 ? 'primary' : 'neutral'"
              icon="settings-2"
              data-test="record-columns-toggle"
              @click="pickerOpen = !pickerOpen"
            >
              显示列 {{ visibleColumns.length }}/{{ props.columns.length }}
            </DtButton>
            <DtButton
              v-if="hiddenKeys.size > 0"
              size="sm"
              variant="ghost"
              intent="neutral"
              data-test="record-columns-reset"
              @click="showAllColumns"
            >
              恢复全部列
            </DtButton>
          </div>
          <div
            v-if="pickerOpen"
            class="flex flex-col gap-2 rounded-md border border-border-subtle bg-surface-panel p-2.5"
            data-test="record-columns-panel"
          >
            <div class="flex flex-wrap items-center gap-2">
              <DtInput
                v-model="columnQuery"
                class="w-60 max-w-full"
                size="sm"
                type="search"
                aria-label="搜索显示列"
                placeholder="搜索列名或标识…"
                data-test="record-columns-search"
              >
                <template #leading
                  ><DtIcon name="search" :size="14"
                /></template>
              </DtInput>
              <DtButton
                size="xs"
                variant="ghost"
                intent="neutral"
                data-test="record-columns-all"
                @click="showAllColumns"
              >
                全部显示
              </DtButton>
              <DtButton
                size="xs"
                variant="ghost"
                intent="neutral"
                data-test="record-columns-top10"
                @click="showFirstColumns(10)"
              >
                仅看前 10 列
              </DtButton>
            </div>
            <div
              class="grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3 lg:grid-cols-4"
            >
              <DtCheckbox
                v-for="column in pickerColumns"
                :key="column.key"
                :model-value="!hiddenKeys.has(column.key)"
                :label="column.name"
                @update:model-value="toggleColumn(column.key, $event)"
              />
            </div>
          </div>
        </div>
      </template>

      <template #cell-ts="{ row }">
        <span class="whitespace-nowrap text-text-secondary">{{
          row.time
        }}</span>
      </template>

      <template
        v-for="column in visibleColumns"
        :key="column.key"
        #[cellSlot(column.key)]="{ row }"
      >
        <RecordCell
          :column="column"
          :row="row"
          :median="medians[column.key] ?? null"
          :busy="props.busy"
          @revoke="(target, at) => emit('revoke', target, at)"
        />
      </template>

      <template #cell-author="{ row }">
        <span class="truncate text-xs text-text-disabled">
          {{
            row.record.created_by_name ??
            (row.record.source === 'collect' ? '自动采集' : '—')
          }}
        </span>
      </template>

      <template #cell-actions="{ row }">
        <div class="flex items-center justify-end gap-1">
          <PermGuard :codes="[PERMISSION_CODES.datasetRecordWrite]">
            <DtIconButton
              intent="primary"
              icon="pencil"
              label="编辑数据行"
              :disabled="props.busy"
              @click="emit('edit', row)"
            />
            <DtIconButton
              intent="danger"
              icon="trash"
              label="删除数据行"
              :disabled="props.busy"
              @click="emit('remove', row)"
            />
          </PermGuard>
        </div>
      </template>
      <template #pagination>
        <DtPagination
          class="dt-data-view__pager shrink-0"
          aria-label="数据行翻页"
          :page="props.page"
          :size="props.size"
          :cursor="{ count: props.rows.length, hasNext: props.hasNext }"
          :disabled="props.loading || props.busy"
          @update:page="emit('update:page', $event)"
          @update:size="emit('update:size', $event)"
        />
      </template>
    </DtDataView>
  </div>
</template>
