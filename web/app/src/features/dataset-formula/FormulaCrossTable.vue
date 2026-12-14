<script setup lang="ts">
/**
 * @fileoverview 工具箱里「其他台账的列」那一栏：选一张表，点它的列插入
 * `{表code.列key}`。
 *
 * ⚠ 可跨表引用的名单来自函数目录（`catalog.tables`），列则要再取一次那张表的
 * 列定义——目录只给 code 与名称。
 * ⚠ 这一栏取数失败**只丢跨表引用**，其余照常：编辑器不因此瘸腿，更不弹错
 * （docs/DATASET_DESIGN.md §7.13）。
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

/** 后端一次最多给这么多张台账；台账是业务级别的量，一页足够。 */
const TABLE_PAGE_SIZE = 200

const picked = ref('')
const selected = ref<DatasetTableSummary | null>(null)
const columns = ref<DatasetColumn[]>([])
const loading = ref(false)
/** 取不到列时的一句实话，不是错误弹窗。 */
const failure = ref('')
const raced = useRacedFetch()
/** code → id 的换算表；整份台账清单只在头一次或认不出时取。 */
let idsByCode: Map<string, string> | null = null

const options = computed(() =>
  (props.tables ?? []).map((one) => ({ value: one.code, label: one.name })),
)

function readTables(q: string, page: number, signal: AbortSignal) {
  return dataset.listDatasetTables(
    { q: q || undefined, page, size: 20 },
    signal,
  )
}

function tableOptions(tables: DatasetTableSummary[]) {
  return tables.map(({ id, name, code }) => ({
    value: id,
    label: `${name}（${code}）`,
  }))
}

function selectTable(table: DatasetTableSummary): void {
  selected.value = table
  readColumns(table.code, () => Promise.resolve(table.id))
}

/**
 * 取一份 code → id 换算表。
 * @param signal 被顶掉或关窗时中止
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
 * code → id。目录只给 code，取列定义要 id。缓存里认不出就重取一次清单：
 * 那张表可能是打开编辑器之后才建的。
 * @param code 台账编码
 * @param signal 被顶掉或关窗时中止
 */
async function idOf(code: string, signal: AbortSignal): Promise<string | null> {
  const cached = idsByCode?.get(code)
  if (cached !== undefined) return cached
  return (await loadIds(signal)).get(code) ?? null
}

function onPick(code: string): void {
  readColumns(code, (signal) => idOf(code, signal))
}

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

// 弹窗关掉时作废在飞的那一次：它回来照样写状态，而那份状态已经没人看了
onUnmounted(() => raced.cancel())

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

/* 跨表引用换个色：它读的不是本表的数，混着看会误判口径 */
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
