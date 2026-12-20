<script setup lang="ts">
/**
 * @fileoverview 公式编辑器中的跨台账列引用栏，支持选择来源台账并插入列引用片段。
 */
import { computed, onUnmounted, ref } from 'vue'
import type {
  DatasetColumn,
  DatasetFormulaTable,
  DatasetTableSummary,
} from '@dt/contracts'
import { DtHelpTip, DtSelect } from '@dt/ui'

import * as dataset from '@/api/dataset'
import DirectorySelect from '@/components/directory/DirectorySelect.vue'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { externalRef, type InsertPayload } from './text'

const props = defineProps<{ tables?: readonly DatasetFormulaTable[] }>()

const emit = defineEmits<{ insert: [payload: InsertPayload] }>()

const TABLE_PAGE_SIZE = 200 // 单次拉取台账清单的页大小

const picked = ref('')
const selected = ref<DatasetTableSummary | null>(null)
const columns = ref<DatasetColumn[]>([])
const loading = ref(false)
const failure = ref('')
const raced = useRacedFetch()
let idsByCode: Map<string, string> | null = null

const options = computed(() =>
  (props.tables ?? []).map((one) => ({ value: one.code, label: one.name })),
)

/**
 * 按关键字与页码读取可选台账列表。
 * @param q 搜索关键字
 * @param page 页码
 * @param signal 请求取消信号
 */
function readTables(q: string, page: number, signal: AbortSignal) {
  return dataset.listDatasetTables(
    { q: q || undefined, page, size: 20 },
    signal,
  )
}

/**
 * 将台账摘要列表转换为下拉选项。
 * @param tables 台账摘要列表
 */
function tableOptions(tables: DatasetTableSummary[]) {
  return tables.map(({ id, name, code }) => ({
    value: id,
    label: `${name}（${code}）`,
  }))
}

/**
 * 选中来源台账并加载其列定义。
 * @param table 选中的台账摘要
 */
function selectTable(table: DatasetTableSummary): void {
  selected.value = table
  readColumns(table.code, () => Promise.resolve(table.id))
}

/**
 * 读取台账编码到标识的映射表。
 * @param signal 请求取消信号
 */
async function loadIds(signal: AbortSignal): Promise<Map<string, string>> {
  const page = await dataset.listDatasetTables(
    { size: TABLE_PAGE_SIZE },
    signal,
  )
  idsByCode = new Map(page.items.map((one) => [one.code, one.id]))
  return idsByCode
}

/**
 * 根据台账编码查询对应的台账标识。
 * @param code 台账编码
 * @param signal 请求取消信号
 */
async function idOf(code: string, signal: AbortSignal): Promise<string | null> {
  const cached = idsByCode?.get(code)
  if (cached !== undefined) return cached
  return (await loadIds(signal)).get(code) ?? null
}

/**
 * 处理按编码选择来源台账并触发列加载。
 * @param code 台账编码
 */
function onPick(code: string): void {
  readColumns(code, (signal) => idOf(code, signal))
}

/**
 * 加载指定台账的列定义并更新界面状态。
 * @param code 台账编码
 * @param loadId 获取台账标识的异步函数
 */
function readColumns(
  code: string,
  loadId: (signal: AbortSignal) => Promise<string | null>,
): void {
  picked.value = code
  columns.value = []
  failure.value = ''
  if (code === '') {
    raced.cancel()
    loading.value = false
    return
  }
  loading.value = true
  void raced.run(
    async (signal) => {
      const id = await loadId(signal)
      return id === null ? null : await dataset.listDatasetColumns(id, signal)
    },
    {
      ok: (result) => {
        columns.value = result ?? []
        failure.value = result === null ? '未找到所选台账，请重新选择。' : ''
      },
      fail: () => (failure.value = '台账列加载失败，请手动输入跨表引用。'),
      settled: () => (loading.value = false),
    },
  )
}

onUnmounted(() => raced.cancel())

/**
 * 向父级发送跨表列引用插入载荷。
 * @param column 目标数据列
 */
function insert(column: DatasetColumn): void {
  const snippet = externalRef(picked.value, column.key)
  emit('insert', { snippet, caret: snippet.length })
}
</script>

<template>
  <section
    v-if="props.tables === undefined || props.tables.length > 0"
    class="flex flex-col gap-1"
  >
    <span class="text-2xs text-text-disabled">
      跨台账引用
      <DtHelpTip
        label="跨台账引用说明"
        text="直接引用其他台账的列时，系统选取不晚于当前行时刻的最新记录。例如当前行为 10:00，来源记录分别为 09:55 和 10:01，系统使用 09:55 的记录。"
      />
    </span>
    <div class="max-w-xs">
      <DtSelect
        v-if="props.tables !== undefined"
        :model-value="picked"
        :options="options"
        size="sm"
        aria-label="引用台账"
        :display="{ placeholder: '请选择来源台账' }"
        @update:model-value="onPick"
      />
      <DirectorySelect
        v-else
        :model-value="selected?.id ?? ''"
        :read-page="readTables"
        :options-of="tableOptions"
        aria-label="引用台账"
        size="sm"
        :display="{
          placeholder: '请选择来源台账',
          searchPlaceholder: '搜索台账名称或编码',
          selectedLabel: selected?.name,
        }"
        @select="selectTable"
      />
    </div>
    <p v-if="loading" class="text-2xs text-text-disabled">载入中…</p>
    <p v-else-if="failure" class="text-2xs text-state-warning">{{ failure }}</p>
    <div v-else-if="columns.length > 0" class="flex flex-wrap gap-1.5">
      <button
        v-for="column in columns"
        :key="column.id"
        type="button"
        class="ftb-chip ftb-chip--ext"
        :title="`插入 {${picked}.${column.key}}`"
        @click="insert(column)"
      >
        {{ column.name }}
      </button>
    </div>
    <p v-else-if="picked !== ''" class="text-2xs text-text-disabled">
      所选台账暂无数据列
    </p>
  </section>
</template>

<style scoped lang="scss">
.ftb-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 4px 6px;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}

.ftb-chip--ext {
  border-color: rgba(var(--state-warning-rgb), 0.35);
  background: rgba(var(--state-warning-rgb), 0.05);
  color: var(--state-warning-on-surface);
}

.ftb-chip:hover,
.ftb-chip:focus-visible {
  border-color: var(--border-hover);
}
</style>
