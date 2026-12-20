<script setup lang="ts">
/** @fileoverview 数据列配置表，展示列顺序、名称标识、类型单位、来源与操作入口。 */
import { computed, ref } from 'vue'
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import type {
  DatasetColumn,
  DatasetColumnSource,
  DtDataColumn,
  DtSelectOption,
} from '@dt/contracts'
import { DATASET_COLUMN_SOURCES, PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtSelect,
  DtTag,
} from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import {
  SOURCE_OPTIONS,
  sourceDetail,
  sourceMeta,
  typeLabel,
} from '../scripts/columnView'

// 列表表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'order', label: '顺序', width: '6.5rem' },
  { key: 'name', label: '列', card: 'title' },
  { key: 'data_type', label: '类型', width: '8rem' },
  { key: 'source', label: '来源', width: '8rem', card: 'meta' },
  { key: 'detail', label: '来源详情' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '6rem',
    card: 'actions',
  },
]

// 来源筛选下拉选项
const SOURCE_FILTER_OPTIONS: readonly DtSelectOption[] = [
  { value: '', label: '全部来源' },
  ...SOURCE_OPTIONS,
]

// 无数据列时的空态文案
const EMPTY = {
  title: '当前台账暂无数据列',
  hint: '点击「新增列」，配置人工录入、点位汇总或公式计算列。',
}

// 筛选无匹配时的空态文案
const FILTER_EMPTY = {
  title: '没有匹配的数据列',
  hint: '请调整关键词或来源筛选条件。',
}

const props = defineProps<{
  columns: readonly DatasetColumn[]
  busy: boolean
}>()

const emit = defineEmits<{
  edit: [column: DatasetColumn]
  remove: [column: DatasetColumn]
  move: [column: DatasetColumn, delta: -1 | 1]
}>()

const keyword = ref('')
const sourceFilter = ref<DatasetColumnSource | ''>('')

const isFiltered = computed(
  () => keyword.value.trim() !== '' || sourceFilter.value !== '',
)

const orderIndexById = computed(() => {
  const map = new Map<string, number>()
  props.columns.forEach((column, idx) => {
    map.set(column.id, idx + 1)
  })
  return map
})

const filteredColumns = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const source = sourceFilter.value
  if (q === '' && source === '') return props.columns
  return props.columns.filter((column) => {
    if (source !== '' && column.source !== source) return false
    if (q === '') return true
    const detail = sourceDetail(column)
    return (
      column.name.toLowerCase().includes(q) ||
      column.key.toLowerCase().includes(q) ||
      detail.text.toLowerCase().includes(q) ||
      (column.unit?.toLowerCase().includes(q) ?? false)
    )
  })
})

/**
 * 设置当前来源筛选条件。
 * @param value 选中的来源标识或空串
 */
function setSourceFilter(value: string): void {
  sourceFilter.value =
    DATASET_COLUMN_SOURCES.find((item) => item === value) ?? ''
}

/** 清空关键词与来源筛选条件。 */
function resetFilters(): void {
  keyword.value = ''
  sourceFilter.value = ''
}
</script>

<template>
  <DtDataView
    view="table"
    class="min-h-0 flex-1"
    :columns="COLUMNS"
    :rows="filteredColumns"
    :empty="isFiltered ? FILTER_EMPTY : EMPTY"
    :layout="{ minWidth: '62rem', toggle: false, fixedLayout: true }"
  >
    <template v-if="props.columns.length > 0" #toolbar>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <DtInput
          v-model="keyword"
          class="w-64 max-w-full min-w-0"
          size="sm"
          type="search"
          aria-label="筛选数据列"
          placeholder="筛选列名称、标识或来源…"
          data-test="column-search"
        >
          <template #leading><DtIcon name="search" :size="14" /></template>
        </DtInput>
        <DtSelect
          :model-value="sourceFilter"
          size="sm"
          aria-label="按来源筛选列"
          :options="SOURCE_FILTER_OPTIONS"
          data-test="column-source-filter"
          @update:model-value="setSourceFilter"
        />
        <DtButton
          v-if="isFiltered"
          size="sm"
          variant="ghost"
          intent="neutral"
          data-test="column-filter-reset"
          @click="resetFilters"
        >
          清空筛选
        </DtButton>
      </div>
    </template>

    <template #summary>
      <template v-if="isFiltered">
        匹配 {{ filteredColumns.length }} / {{ props.columns.length }} 列
      </template>
      <template v-else>共 {{ props.columns.length }} 列</template>
    </template>

    <template #cell-order="{ row, index }">
      <div
        class="flex items-center gap-1"
        :title="isFiltered ? '请先清空筛选再调整列顺序' : undefined"
      >
        <span class="w-5 shrink-0 text-xs text-text-secondary">
          {{ orderIndexById.get(row.id) ?? index + 1 }}
        </span>
        <PermGuard :codes="[PERMISSION_CODES.datasetManage]">
          <DtButton
            variant="ghost"
            intent="neutral"
            size="xs"
            icon="arrow-up"
            aria-label="上移"
            :disabled="isFiltered || index === 0 || props.busy"
            @click="emit('move', row, -1)"
          />
          <DtButton
            variant="ghost"
            intent="neutral"
            size="xs"
            icon="arrow-down"
            aria-label="下移"
            :disabled="
              isFiltered || index === props.columns.length - 1 || props.busy
            "
            @click="emit('move', row, 1)"
          />
        </PermGuard>
      </div>
    </template>

    <template #cell-name="{ row }">
      <div class="min-w-0">
        <p class="truncate">{{ row.name }}</p>
        <p class="truncate text-xs text-text-secondary">
          {{ '{' + row.key + '}' }}
          <span v-if="row.is_required" class="text-state-warning">必填</span>
        </p>
      </div>
    </template>

    <template #cell-data_type="{ row }">
      <span class="text-text-secondary">{{ typeLabel(row.data_type) }}</span>
      <span v-if="row.unit" class="ml-1 text-xs text-text-secondary">
        {{ row.unit }}
      </span>
    </template>

    <template #cell-source="{ row }">
      <DtTag size="sm" :intent="sourceMeta(row.source).intent">
        {{ sourceMeta(row.source).label }}
      </DtTag>
    </template>

    <template #cell-detail="{ row }">
      <FormulaDisplay
        v-if="row.source === 'formula' && row.formula"
        :source="row.formula"
      />
      <div
        v-else
        class="flex min-w-0 items-center gap-1.5"
        :title="sourceDetail(row).title"
      >
        <DtTag v-if="sourceDetail(row).aggLabel" size="sm" intent="primary">
          {{ sourceDetail(row).aggLabel }}
        </DtTag>
        <span class="truncate text-xs text-text-secondary">
          {{ sourceDetail(row).text }}
        </span>
      </div>
    </template>

    <template #cell-actions="{ row }">
      <div class="flex items-center justify-end gap-1">
        <PermGuard :codes="[PERMISSION_CODES.datasetManage]">
          <DtIconButton
            intent="primary"
            icon="pencil"
            label="编辑列"
            :disabled="props.busy"
            @click="emit('edit', row)"
          />
          <DtIconButton
            intent="danger"
            icon="trash"
            label="删除列"
            :disabled="props.busy"
            @click="emit('remove', row)"
          />
        </PermGuard>
      </div>
    </template>
  </DtDataView>
</template>
