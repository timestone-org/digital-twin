<script setup lang="ts">
/** @fileoverview 公式函数选择面板，支持分类筛选、关键词搜索及点击插入函数。 */
import { computed, ref } from 'vue'
import type {
  DatasetCatalogChoice,
  DatasetCatalogFunction,
} from '@dt/contracts'
import { DtIcon, DtInput } from '@dt/ui'

import { functionSnippet, type InsertPayload } from '../scripts/formulaText'

const props = defineProps<{
  categories: readonly DatasetCatalogChoice[]
  functions: readonly DatasetCatalogFunction[]
  selection: string
}>()

const emit = defineEmits<{ insert: [payload: InsertPayload] }>()

const keyword = ref('')
const category = ref('')

const OTHER_CATEGORY = 'dataset.formula.other' // 未归类函数的兜底分类

const knownCategories = computed(
  () => new Set(props.categories.map((one) => one.value)),
)

const buckets = computed(() => {
  const named = props.categories.filter((one) =>
    props.functions.some((fn) => fn.category === one.value),
  )
  const hasOrphan = props.functions.some(
    (fn) => !knownCategories.value.has(fn.category),
  )
  return hasOrphan
    ? [...named, { value: OTHER_CATEGORY, label: '其它' }]
    : named
})

/**
 * 判断函数是否归属指定分类桶。
 * @param fn 函数目录条目
 * @param bucket 目标分类标识
 */
function inBucket(fn: DatasetCatalogFunction, bucket: string): boolean {
  return bucket === OTHER_CATEGORY
    ? !knownCategories.value.has(fn.category)
    : fn.category === bucket
}

/**
 * 判断函数是否匹配搜索关键词。
 * @param fn 函数目录条目
 * @param word 小写搜索关键词
 */
function matches(fn: DatasetCatalogFunction, word: string): boolean {
  if (word === '') return true
  const haystack = `${fn.name} ${fn.description} ${fn.signature}`
  return haystack.toLowerCase().includes(word)
}

const groups = computed(() => {
  const word = keyword.value.trim().toLowerCase()
  return buckets.value
    .filter((one) => category.value === '' || one.value === category.value)
    .map((one) => ({
      value: one.value,
      label: one.label,
      items: props.functions.filter(
        (fn) => inBucket(fn, one.value) && matches(fn, word),
      ),
    }))
    .filter((one) => one.items.length > 0)
})

const willWrap = computed(() => props.selection.trim() !== '')

/**
 * 派发指定函数的插入载荷。
 * @param fn 待插入的函数条目
 */
function insert(fn: DatasetCatalogFunction): void {
  emit('insert', functionSnippet(fn, props.selection))
}

/** 回车时插入当前筛选结果中的首个函数。 */
function onEnter(): void {
  const first = groups.value[0]?.items[0]
  if (first !== undefined) insert(first)
}

/**
 * 生成函数的悬停说明文本。
 * @param fn 函数目录条目
 */
function tipOf(fn: DatasetCatalogFunction): string {
  const arity =
    fn.max_args === null
      ? `${fn.min_args} 个及以上参数`
      : fn.min_args === fn.max_args
        ? `${fn.min_args} 个参数`
        : `${fn.min_args}~${fn.max_args} 个参数`
  return `${fn.signature}\n${fn.description}\n（${arity}）\n例：${fn.example}`
}

/**
 * 截取函数说明的首句作为卡片摘要。
 * @param fn 函数目录条目
 */
function briefOf(fn: DatasetCatalogFunction): string {
  return fn.description.split(/[；。（(]/)[0] ?? fn.description
}
</script>

<template>
  <details>
    <summary class="ftb-head cursor-pointer">
      函数（{{ props.functions.length }} 个，展开搜索选用）
      <span v-if="willWrap" class="ftb-wrap">将套住选中的内容</span>
    </summary>

    <div class="mt-1.5 flex flex-col gap-1.5">
      <div class="w-48">
        <DtInput
          v-model="keyword"
          size="sm"
          aria-label="搜函数"
          placeholder="搜函数名或中文，如 对数 / LN"
          @keydown.enter.prevent="onEnter"
        />
      </div>

      <div class="flex flex-wrap items-center gap-1">
        <button
          type="button"
          class="ftb-cat"
          :class="{ 'ftb-cat--on': category === '' }"
          @click="category = ''"
        >
          全部
        </button>
        <button
          v-for="one in buckets"
          :key="one.value"
          type="button"
          class="ftb-cat"
          :class="{ 'ftb-cat--on': category === one.value }"
          @click="category = one.value"
        >
          {{ one.label }}
        </button>
      </div>

      <p
        v-if="groups.length === 0"
        class="flex items-center gap-1.5 py-1 text-2xs text-text-disabled"
      >
        <DtIcon name="search" :size="14" />
        没有匹配「{{ keyword }}」的函数
      </p>

      <div
        v-for="group in groups"
        :key="group.value"
        class="flex flex-col gap-1"
      >
        <span class="ftb-head">{{ group.label }}</span>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="fn in group.items"
            :key="fn.name"
            type="button"
            class="ftb-fn"
            :title="tipOf(fn)"
            @click="insert(fn)"
          >
            <span class="ftb-fn__name">{{ fn.name }}</span>
            <span class="ftb-fn__desc">{{ briefOf(fn) }}</span>
          </button>
        </div>
      </div>
    </div>
  </details>
</template>

<style scoped lang="scss">
.ftb-head {
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

.ftb-wrap {
  color: var(--accent-on-surface);
}

.ftb-cat {
  border-radius: var(--radius-sm);
  padding: 2px 6px;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  transition:
    color 0.15s ease,
    background-color 0.15s ease;
}

.ftb-cat:hover {
  color: var(--text-secondary);
}

.ftb-cat--on {
  background: rgba(var(--accent-primary-rgb), 0.15);
  color: var(--accent-on-surface);
}

.ftb-fn {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: rgba(var(--accent-primary-rgb), 0.03);
  padding: 4px 6px;
  text-align: left;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.ftb-fn:hover,
.ftb-fn:focus-visible {
  border-color: var(--border-hover);
  background: rgba(var(--accent-primary-rgb), 0.1);
}

.ftb-fn__name {
  color: var(--accent-on-surface);
  font-size: 12px;
}

.ftb-fn__desc {
  max-width: 8rem;
  overflow: hidden;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
