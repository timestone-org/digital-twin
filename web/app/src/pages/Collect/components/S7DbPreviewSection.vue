<script setup lang="ts">
/**
 * @fileoverview S7 DB 批量建点预览区：全选、关键字筛选、编码冲突定位、一键去重与分页渲染。
 */
import { computed, ref, watch } from 'vue'
import type { DtTableColumn } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtEmpty,
  DtIcon,
  DtInput,
  DtPagination,
  DtTable,
  DtTag,
} from '@dt/ui'

import type { S7BatchDraft } from '../scripts/s7DbParser'

const props = defineProps<{
  rows: readonly S7BatchDraft[]
  selected: ReadonlySet<string>
  problems: ReadonlyMap<string, string>
  disabled: boolean
}>()

const emit = defineEmits<{
  toggleRow: [id: string, enabled: boolean]
  selectAll: []
  clearSelection: []
  updateRow: [id: string, key: 'name' | 'code', value: string]
  dedupeCodes: []
}>()

// 预览表格列定义
const COLUMNS: readonly DtTableColumn[] = [
  { key: 'select', label: '', width: '2.75rem' },
  { key: 'address', label: '规范寻址串', width: '11rem' },
  { key: 'classic', label: '对照记法', width: '8.5rem' },
  { key: 'name', label: '名称', width: '11rem' },
  { key: 'code', label: '点位编码', width: '11.5rem' },
  { key: 'type', label: '类型', width: '4.5rem' },
]

const PAGE_SIZES = [10, 20, 50, 100] as const // 分页大小选项

const keyword = ref('')
const page = ref(1)
const size = ref(20)

const filteredRows = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  if (!query) return props.rows
  return props.rows.filter(
    (row) =>
      row.name.toLowerCase().includes(query) ||
      row.code.toLowerCase().includes(query) ||
      row.address.toLowerCase().includes(query) ||
      row.classic.toLowerCase().includes(query),
  )
})

const pagedRows = computed(() => {
  const start = (page.value - 1) * size.value
  return filteredRows.value.slice(start, start + size.value)
})

const allSelected = computed(
  () =>
    props.rows.length > 0 &&
    props.rows.every((row) => props.selected.has(row.id)),
)

watch(
  () => props.rows.length,
  () => {
    page.value = 1
    keyword.value = ''
  },
)

watch(keyword, () => {
  page.value = 1
})

/** 清空筛选并跳转到首个存在编码问题的点位所在页。 */
function jumpToFirstProblem(): void {
  keyword.value = ''
  const index = props.rows.findIndex(
    (row) => props.selected.has(row.id) && props.problems.has(row.address),
  )
  if (index >= 0) page.value = Math.floor(index / size.value) + 1
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <DtTag size="sm">
          已选 {{ selected.size }} / {{ rows.length }} 项
        </DtTag>
        <DtButton
          variant="ghost"
          size="sm"
          :disabled="disabled || allSelected"
          @click="emit('selectAll')"
        >
          全选全部
        </DtButton>
        <DtButton
          variant="ghost"
          size="sm"
          :disabled="disabled || selected.size === 0"
          @click="emit('clearSelection')"
        >
          清空选择
        </DtButton>
        <DtButton
          v-if="problems.size > 0"
          variant="outline"
          size="sm"
          intent="warning"
          :disabled="disabled"
          @click="jumpToFirstProblem"
        >
          定位首个问题
        </DtButton>
        <DtButton
          v-if="problems.size > 0"
          variant="outline"
          size="sm"
          intent="primary"
          :disabled="disabled"
          @click="emit('dedupeCodes')"
        >
          自动去重冲突编码
        </DtButton>
      </div>

      <DtInput
        v-model="keyword"
        class="w-56"
        size="sm"
        aria-label="筛选待创建 S7 点位"
        placeholder="筛选名称、编码或寻址串"
        :disabled="disabled"
      >
        <template #leading><DtIcon name="search" :size="14" /></template>
      </DtInput>
    </div>

    <DtEmpty
      v-if="filteredRows.length === 0"
      size="inline"
      title="当前筛选条件下没有匹配的 S7 点位"
    />

    <DtCard v-else padding="none" class="overflow-hidden">
      <div class="max-h-64 overflow-auto">
        <DtTable
          :columns="COLUMNS"
          :rows="pagedRows"
          fixed-layout
          caption="待创建 S7 点位预览"
        >
          <template #cell-select="{ row }">
            <DtCheckbox
              :model-value="selected.has(row.id)"
              :aria-label="`选择 ${row.name}`"
              :disabled="disabled"
              @update:model-value="emit('toggleRow', row.id, $event)"
            />
          </template>
          <template #cell-address="{ row }">
            <DtTag mono size="sm">{{ row.address }}</DtTag>
          </template>
          <template #cell-classic="{ row }">
            <span class="font-mono text-xs text-text-secondary">{{
              row.classic
            }}</span>
          </template>
          <template #cell-name="{ row }">
            <DtInput
              :model-value="row.name"
              size="sm"
              :disabled="disabled"
              @update:model-value="emit('updateRow', row.id, 'name', $event)"
            />
          </template>
          <template #cell-code="{ row }">
            <DtInput
              :model-value="row.code"
              size="sm"
              class="font-mono"
              :disabled="disabled"
              @update:model-value="emit('updateRow', row.id, 'code', $event)"
            />
            <span
              v-if="problems.has(row.address)"
              class="mt-0.5 block whitespace-normal break-words text-xs leading-snug text-state-danger"
            >
              {{ problems.get(row.address) }}
            </span>
          </template>
          <template #cell-type="{ row }">
            <span class="text-xs text-text-secondary">{{ row.fieldType }}</span>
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
      :disabled="disabled"
      aria-label="S7 点位预览分页"
      @update:page="page = $event"
      @update:size="size = $event"
    />
  </div>
</template>
