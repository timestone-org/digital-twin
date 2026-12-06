<script setup lang="ts" generic="T extends { id: string }">
/** @fileoverview 通过服务端关键字和页码查找目录项，保留当前选择。 */
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import type { DtSelectOption, DtSize, Page } from '@dt/contracts'
import { DtButton, DtSelect } from '@dt/ui'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'

interface DirectoryDisplay {
  placeholder: string
  searchPlaceholder: string
  selectedLabel?: string | undefined
  clearLabel?: string
}

const props = defineProps<{
  modelValue: string
  label?: string
  ariaLabel?: string
  size?: DtSize
  display: DirectoryDisplay
  readPage: (
    q: string,
    page: number,
    signal: AbortSignal,
  ) => Promise<Page<T> & { revision?: string | null }>
  optionsOf: (rows: T[]) => DtSelectOption[]
}>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  select: [row: T, label: string]
}>()
const request = useRacedFetch()
const items = shallowRef<T[]>([])
const query = ref('')
const options = computed(() => {
  const found = props.optionsOf(items.value)
  return !query.value && props.display.clearLabel
    ? [{ value: '', label: props.display.clearLabel }, ...found]
    : found
})
const onlyClear = computed(
  () => !query.value && props.display.clearLabel && options.value.length === 1,
)
const page = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
let revision: string | null = null
let timer: ReturnType<typeof setTimeout> | undefined
const emptyText = computed(() => {
  if (loading.value) return '正在读取…'
  if (error.value) return '读取失败'
  return hasMore.value ? '本页没有合适选项，可继续加载' : '没有匹配的选项'
})

async function read(): Promise<void> {
  loading.value = true
  error.value = ''
  const next = page.value + 1
  await request.run((signal) => props.readPage(query.value, next, signal), {
    ok: (found) => {
      if (next > 1 && (found.revision ?? null) !== revision) {
        items.value = []
        page.value = 0
        hasMore.value = false
        error.value = '目录已变化，请重新读取'
        return
      }
      revision = found.revision ?? null
      const rows = new Map(items.value.map((row) => [row.id, row]))
      for (const row of found.items) rows.set(row.id, row)
      items.value = [...rows.values()]
      page.value = found.page
      hasMore.value = found.page * found.size < found.total
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

function close(): void {
  clearTimeout(timer)
  request.cancel()
  loading.value = false
}
function search(keyword: string): void {
  close()
  items.value = []
  page.value = 0
  revision = null
  hasMore.value = false
  error.value = ''
  query.value = keyword.trim()
  loading.value = true
  if (!query.value) void read()
  else
    timer = setTimeout(() => {
      void read()
    }, 180)
}
function pick(value: string): void {
  const option = options.value.find((row) => row.value === value)
  const row = items.value.find((item) => item.id === value)
  if (row && option) emit('select', row, option.label)
  emit('update:modelValue', value)
}
onScopeDispose(close)
</script>

<template>
  <DtSelect
    :model-value="modelValue"
    :label="label"
    :aria-label="ariaLabel"
    :size="size"
    :options="options"
    :display="{
      searchable: 'remote',
      ...display,
      emptyText,
    }"
    @search="search"
    @close="close"
    @update:model-value="pick"
  >
    <template v-if="error || hasMore || onlyClear" #menu-actions>
      <span
        v-if="onlyClear && !error"
        role="status"
        class="text-xs text-text-secondary"
        >{{ emptyText }}</span
      >
      <span v-if="error" role="alert" class="text-xs text-danger">{{
        error
      }}</span>
      <DtButton
        v-if="error || hasMore"
        size="sm"
        variant="ghost"
        :disabled="loading"
        @click="read"
        >{{ error ? '重新读取' : '加载更多' }}</DtButton
      >
    </template>
  </DtSelect>
</template>
