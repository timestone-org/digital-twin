<script setup lang="ts">
/**
 * @fileoverview 分页导航组件，提供条目区间摘要、页码切换与每页条数选择。
 */
import { computed, watch } from 'vue'
import type { DtSelectOption } from '@dt/contracts'
import DtButton from '../DtButton/DtButton.vue'
import DtSelect from '../DtSelect/DtSelect.vue'
import {
  DT_PAGE_SIZE_OPTIONS,
  buildPageItems,
  clampPage,
  itemRange,
  pageCount,
} from './pages'

const props = withDefaults(
  defineProps<{
    page: number
    /** 游标列表省略 size 时仅显示前后页。 */
    size?: number
    total?: number
    cursor?: { count: number; hasNext: boolean; hasPrev?: boolean }
    disabled?: boolean | undefined
    sizeOptions?: readonly number[] | undefined
    ariaLabel?: string | undefined
  }>(),
  { total: 0, sizeOptions: () => DT_PAGE_SIZE_OPTIONS, ariaLabel: '分页' },
)

const emit = defineEmits<{
  'update:page': [value: number]
  'update:size': [value: number]
}>()

const lastReachable = computed(() =>
  props.cursor
    ? Math.max(1, props.page) + Number(props.cursor.hasNext)
    : pageCount(props.total, props.size ?? 0),
)
const current = computed(() => clampPage(props.page, lastReachable.value))

watch(
  [current, () => props.page],
  ([clamped, given]) => {
    if (clamped !== given) emit('update:page', clamped)
  },
  { immediate: true },
)
const items = computed(() =>
  props.size === undefined
    ? []
    : buildPageItems(current.value, lastReachable.value),
)
const hasPrev = computed(() => props.cursor?.hasPrev ?? current.value > 1)
const hasNext = computed(() => current.value < lastReachable.value)

const summary = computed(() => {
  if (props.cursor)
    return `第 ${current.value} 页 · 本页 ${props.cursor.count} 条`
  if (props.total <= 0 || props.size === undefined) return '共 0 条'
  const range = itemRange(current.value, props.size, props.total)
  return `第 ${range.from}–${range.to} 条，共 ${props.total} 条`
})

const sizeChoices = computed<DtSelectOption[]>(() => {
  if (props.size === undefined) return []
  const values = props.sizeOptions.includes(props.size)
    ? [...props.sizeOptions]
    : [...props.sizeOptions, props.size].sort((a, b) => a - b)
  return values.map((value) => ({
    value: String(value),
    label: `${value} 条/页`,
  }))
})

/**
 * 切换至指定页码。
 * @param page 目标页码
 */
function go(page: number): void {
  if (props.disabled || page === current.value || page > lastReachable.value)
    return
  if (page < 1 && !props.cursor?.hasPrev) return
  emit('update:page', page)
}

/**
 * 变更每页条数并在非游标模式下回到第一页。
 * @param value 选中的每页条数字符串
 */
function onSize(value: string): void {
  if (props.disabled || !sizeChoices.value.some((item) => item.value === value))
    return
  if (!props.cursor) emit('update:page', 1)
  emit('update:size', Number(value))
}
</script>

<template>
  <nav class="dt-pagination" :aria-label="ariaLabel">
    <p class="dt-pagination__summary">{{ summary }}</p>

    <div class="dt-pagination__pages">
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        :disabled="disabled || !hasPrev"
        @click="go(current - 1)"
      >
        上一页
      </DtButton>

      <template v-for="item in items" :key="item.key">
        <DtButton
          v-if="item.kind === 'page'"
          class="dt-pagination__page"
          :disabled="disabled"
          size="sm"
          :variant="item.page === current ? 'soft' : 'ghost'"
          :intent="item.page === current ? 'primary' : 'neutral'"
          :aria-current="item.page === current ? 'page' : undefined"
          @click="go(item.page)"
        >
          {{ item.page }}
        </DtButton>
        <span v-else class="dt-pagination__gap" aria-hidden="true">…</span>
      </template>

      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        :disabled="disabled || !hasNext"
        @click="go(current + 1)"
      >
        下一页
      </DtButton>
    </div>

    <DtSelect
      v-if="sizeChoices.length > 1"
      :disabled="disabled"
      class="dt-pagination__size"
      size="sm"
      :model-value="String(size)"
      :options="sizeChoices"
      aria-label="每页条数"
      @update:model-value="onSize"
    />
  </nav>
</template>

<style scoped lang="scss">
.dt-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;

  &__summary {
    margin: 0;
    font-size: 12px;
    color: var(--text-disabled);
  }

  &__pages {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }

  &__page {
    min-width: var(--ctl-h-sm);
    padding: 0 6px;
  }

  &__gap {
    padding: 0 2px;
    font-size: 12px;
    color: var(--text-disabled);
    user-select: none;
  }

  &__size {
    width: 7.5rem;
  }
}
</style>
