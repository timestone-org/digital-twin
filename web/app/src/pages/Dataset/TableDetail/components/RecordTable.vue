<script setup lang="ts">
/**
 * @fileoverview 数据表格：数据时间 + 台账自己的列 + 录入者 + 行内动作。
 *
 * ⚠ 中间那段列是**动态**的，由台账的列配置驱动，故用 computed 拼 `DtDataColumn[]`
 * 配动态插槽名。`data-view-slots.contract.spec.ts` 只认 `const XXX_COLUMNS`
 * 形式的静态常量，扫不到这里——动态表的列⇄槽一致性由 RecordTable.spec.ts 自己
 * 钉一条（docs/DATASET_DESIGN.md §7.11）。
 * ⚠ 动态列的 key 一律加前缀：列标识由用户自定，正好起名叫 `ts` 或 `actions` 时
 * 会和固定列撞名，撞上的那一格会静默显示成另一列的内容。
 * ⚠ 翻页是游标不是页码，因此不给 `DtDataView` 传 `pagination`：这个端点根本
 * 给不出 total（§6.1）。
 */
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

const LEAD_COLUMNS: readonly DtDataColumn[] = [
  {
    key: 'ts',
    label: '数据时间',
    width: '12rem',
    card: 'title',
    sticky: 'start',
  },
]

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

const EMPTY = {
  title: '当前台账暂无记录',
  hint: '点击「录入数据」可添加记录，公式列将在保存时自动计算。自动采集的台账在首个采集周期结束后生成记录。',
}

// 动态列的 key 前缀，见文件头
const VALUE_PREFIX = 'value:'
// 超过此列数时提供列显隐筛选条，方便宽表聚焦核心指标
const WIDE_COLUMN_THRESHOLD = 6
// 每列基础宽度（rem）与固定列总宽（ts 12 + author 8 + actions 6）
const DATA_COL_REM = 9
const FIXED_COLS_REM = 26
const MIN_TABLE_REM = 60

const props = defineProps<{
  rows: readonly RecordRow[]
  columns: readonly DatasetColumn[]
  loading: boolean
  error: string | null
  /** 1 起的页序。游标分页没有总数，所以只说得出这个。 */
  page: number
  size: number
  hasNext: boolean
  /** 有一次写在飞：行内动作跟着禁用。 */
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

function toggleColumn(key: string, visible: boolean): void {
  const next = new Set(hiddenKeys.value)
  if (visible) next.delete(key)
  else next.add(key)
  hiddenKeys.value = next
}

function showAllColumns(): void {
  hiddenKeys.value = new Set()
}

function showFirstColumns(limit: number): void {
  const next = new Set<string>()
  props.columns.slice(limit).forEach((column) => {
    next.add(column.key)
  })
  hiddenKeys.value = next
}

/**
 * 一列在表格里的 key。
 * @param key 列标识
 */
function valueKey(key: string): string {
  return `${VALUE_PREFIX}${key}`
}

/**
 * 一列的单元格插槽名。动态插槽名写在属性位置不能带反引号，只能走函数。
 * @param key 列标识
 */
function cellSlot(key: string): `cell-${string}` {
  return `cell-${valueKey(key)}`
}

/** 表头带上单位：不带的话「1.8」到底是吨还是万吨全靠猜。 */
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
    // 数值靠右：位数一变，左对齐的数字就对不上行
    ...(column.data_type === 'number' ? { align: 'right' as const } : {}),
  })),
  ...TAIL_COLUMNS,
])

const tableMinWidth = computed(
  () =>
    `${Math.max(MIN_TABLE_REM, FIXED_COLS_REM + visibleColumns.value.length * DATA_COL_REM)}rem`,
)

// 「样本太少」是相对判断，基准是本列在当前这一页的中位数
const medians = computed(() => sampleMedians(props.columns, props.rows))
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2">
    <!-- 钉死表格视图：数据表读的是「一列一列对下来」，卡片视图给不了这件事 -->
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

      <!-- 自动采集的行没有录入者，说「自动采集」而不是留一个破折号：
           后者会被读成「不知道是谁写的」 -->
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
