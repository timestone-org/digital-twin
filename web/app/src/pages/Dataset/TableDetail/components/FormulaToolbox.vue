<script setup lang="ts">
/** @fileoverview 公式工具箱，提供本表列、跨表列、公式库、函数、运算符与时间窗写法插入。 */
import { computed, ref } from 'vue'
import type { DatasetFormulaCatalog } from '@dt/contracts'
import { DtInput } from '@dt/ui'

import FormulaCrossTable from '@/features/dataset-formula/FormulaCrossTable.vue'
import FormulaFunctionPicker from './FormulaFunctionPicker.vue'
import {
  columnRef,
  librarySnippet,
  operatorSnippet,
  operatorTokens,
  windowSnippet,
  type InsertPayload,
} from '../scripts/formulaText'

const props = defineProps<{
  catalog: DatasetFormulaCatalog | null
  used: ReadonlySet<string>
  selection: string
}>()

const emit = defineEmits<{ insert: [payload: InsertPayload] }>()

const libraryKeyword = ref('')

const columns = computed(() => props.catalog?.columns ?? [])
const tables = computed(() => props.catalog?.tables ?? [])
const categories = computed(() => props.catalog?.categories ?? [])
const functions = computed(() => props.catalog?.functions ?? [])
const windowUnits = computed(() => props.catalog?.window_units ?? [])
const rules = computed(() => props.catalog?.rules ?? [])

const operators = computed(() =>
  (props.catalog?.operators ?? []).flatMap((one) =>
    operatorTokens(one.value).map((symbol) => ({ symbol, desc: one.label })),
  ),
)

const library = computed(() => {
  const word = libraryKeyword.value.trim().toLowerCase()
  const all = props.catalog?.library ?? []
  return word === ''
    ? all
    : all.filter((code) => code.toLowerCase().includes(word))
})

/**
 * 派发指定本表列的引用插入载荷。
 * @param key 列标识
 */
function insertColumn(key: string): void {
  const snippet = columnRef(key)
  emit('insert', { snippet, caret: snippet.length })
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <section class="flex flex-col gap-1">
      <span class="ftb-head">本表列（点击插入引用）</span>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="column in columns"
          :key="column.key"
          type="button"
          class="ftb-chip"
          :class="{ 'ftb-chip--used': props.used.has(column.key) }"
          :title="`插入 {${column.key}}${column.unit ? `，单位 ${column.unit}` : ''}`"
          @click="insertColumn(column.key)"
        >
          {{ column.name }}
          <span v-if="column.unit" class="ftb-chip__unit">{{
            column.unit
          }}</span>
        </button>
        <span v-if="columns.length === 0" class="text-2xs text-text-disabled">
          当前台账暂无其他可引用的列
        </span>
      </div>
    </section>

    <FormulaCrossTable :tables="tables" @insert="emit('insert', $event)" />

    <section
      v-if="(props.catalog?.library ?? []).length > 0"
      class="flex flex-col gap-1"
    >
      <div class="flex items-center gap-2">
        <span class="ftb-head">公式库</span>
        <div class="w-36">
          <DtInput
            v-model="libraryKeyword"
            size="sm"
            aria-label="搜库公式"
            placeholder="搜公式标识"
          />
        </div>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="code in library"
          :key="code"
          type="button"
          class="ftb-chip"
          :title="`插入 @${code}()`"
          @click="emit('insert', librarySnippet(code))"
        >
          @{{ code }}
        </button>
      </div>
      <p v-if="library.length === 0" class="text-2xs text-text-disabled">
        没有匹配的库公式
      </p>
    </section>

    <FormulaFunctionPicker
      v-if="functions.length > 0"
      :categories="categories"
      :functions="functions"
      :selection="props.selection"
      @insert="emit('insert', $event)"
    />

    <section v-if="operators.length > 0" class="flex flex-col gap-1">
      <span class="ftb-head">运算符</span>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="op in operators"
          :key="op.symbol"
          type="button"
          class="ftb-op"
          :title="op.desc"
          @click="emit('insert', operatorSnippet(op.symbol))"
        >
          {{ op.symbol }}
        </button>
      </div>
    </section>

    <details v-if="rules.length > 0" class="text-2xs">
      <summary class="ftb-head cursor-pointer">计算规则说明</summary>
      <ul class="mt-1 flex flex-col gap-0.5 pl-4 text-text-disabled">
        <li v-for="rule in rules" :key="rule" class="list-disc">{{ rule }}</li>
      </ul>
    </details>

    <section v-if="windowUnits.length > 0" class="flex flex-col gap-1">
      <span class="ftb-head">时间窗写法（给 *_OVER 用）</span>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="unit in windowUnits"
          :key="unit.value"
          type="button"
          class="ftb-op"
          :title="unit.label"
          @click="emit('insert', windowSnippet(unit.value))"
        >
          '{{ unit.value }}'
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
.ftb-head {
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

.ftb-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: rgba(var(--accent-primary-rgb), 0.04);
  padding: 4px 6px;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}

.ftb-chip:hover,
.ftb-chip:focus-visible {
  border-color: var(--border-hover);
  color: var(--accent-on-surface);
}

.ftb-chip--used {
  border-left: 2px solid var(--accent-primary);
  color: var(--accent-on-surface);
}

.ftb-chip__unit {
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

.ftb-op {
  min-width: 2rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: rgba(var(--accent-primary-rgb), 0.04);
  padding: 4px 0;
  color: var(--text-secondary);
  font-size: 13px;
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}

.ftb-op:hover,
.ftb-op:focus-visible {
  border-color: var(--border-hover);
  color: var(--accent-on-surface);
}
</style>
