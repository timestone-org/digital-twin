<script setup lang="ts" generic="TRow extends { id: string }">
/**
 * @fileoverview DtTable 通用表格组件，按列定义渲染表头、排序、固定列、横向滚动阴影与单元格插槽。
 */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'
import type { DtTableColumn, DtTableSort } from '@dt/contracts'
import DtIcon from '../DtIcon/DtIcon.vue'

const SCROLL_EPSILON = 1 // 判定横向滚动触边时的像素容差

const props = withDefaults(
  defineProps<{
    columns: readonly DtTableColumn[]
    rows: readonly TRow[]
    sort?: DtTableSort | null | undefined
    /** 表格最小宽度，窄屏下横向滚动展示。 */
    minWidth?: string | undefined
    /** 是否启用固定列宽排布。 */
    fixedLayout?: boolean | undefined
    caption?: string | undefined
    /** 是否铺满外层容器高度并在组件内部滚动。 */
    fill?: boolean | undefined
    /** 隐去表头文字但保留可访问名称的列键列表。 */
    hiddenHeaderKeys?: readonly string[] | undefined
  }>(),
  {
    sort: null,
    minWidth: '52rem',
    fixedLayout: false,
    fill: false,
    hiddenHeaderKeys: () => [],
  },
)

const emit = defineEmits<{ 'update:sort': [value: DtTableSort] }>()

defineSlots<{
  [key: `header-${string}`]: (props: { column: DtTableColumn }) => unknown
  [key: `cell-${string}`]: (props: { row: TRow; index: number }) => unknown
}>()

/**
 * 返回列头当前应播报的排序方向状态。
 * @param column 列定义
 */
function ariaSort(column: DtTableColumn): 'ascending' | 'descending' | 'none' {
  if (!column.sortable || props.sort?.key !== column.key) return 'none'
  return props.sort.desc ? 'descending' : 'ascending'
}

/**
 * 响应列头点击并触发排序状态切换。
 * @param column 被点击的列定义
 */
function onSort(column: DtTableColumn): void {
  if (!column.sortable) return
  const active = props.sort?.key === column.key
  emit('update:sort', { key: column.key, desc: active && !props.sort?.desc })
}

/**
 * 判断指定列是否隐藏表头可见文字。
 * @param column 列定义
 */
function isHeaderHidden(column: DtTableColumn): boolean {
  return props.hiddenHeaderKeys.includes(column.key)
}

/**
 * 在鼠标悬停时为溢出截断的单元格同步完整文本提示。
 * @param event 表格内的鼠标悬停事件
 */
function handleOverflowTitle(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const cell = target.closest('td, th')
  if (!cell || cell.closest('table') !== event.currentTarget) return

  const clipped = [target, cell].find((el) => el.scrollWidth > el.clientWidth)
  const title = clipped?.textContent?.trim()
  if (title) cell.setAttribute('title', title)
  else cell.removeAttribute('title')
}

/**
 * 返回首列或末列固定定位时所需的样式类名。
 * @param column 列定义
 * @param index 列序号
 */
function stickyClass(column: DtTableColumn, index: number): string | null {
  if (column.sticky === 'start' && index === 0) return 'is-sticky-start'
  const isLast = index === props.columns.length - 1
  if (column.sticky === 'end' && isLast) return 'is-sticky-end'
  return null
}

const scrollHost = useTemplateRef<HTMLElement>('scrollHost')
const tableHost = useTemplateRef<HTMLTableElement>('tableHost')
const canScrollStart = ref(false)
const canScrollEnd = ref(false)
const hasStickyColumns = computed(
  () =>
    props.columns[0]?.sticky === 'start' ||
    props.columns.at(-1)?.sticky === 'end',
)
let scrollObserver: ResizeObserver | null = null

/** 断开并清理当前横向滚动尺寸观察器。 */
function stopScrollObserver(): void {
  scrollObserver?.disconnect()
  scrollObserver = null
}

/** 依据当前容器横向溢出与滚动位置更新固定列阴影提示状态。 */
function syncScrollShadow(): void {
  const el = scrollHost.value
  if (!el || !hasStickyColumns.value) {
    canScrollStart.value = false
    canScrollEnd.value = false
    return
  }
  const maxScrollLeft = el.scrollWidth - el.clientWidth
  canScrollStart.value =
    maxScrollLeft > SCROLL_EPSILON && el.scrollLeft > SCROLL_EPSILON
  canScrollEnd.value =
    maxScrollLeft > SCROLL_EPSILON &&
    el.scrollLeft + el.clientWidth < el.scrollWidth - SCROLL_EPSILON
}

/** 按固定列存在状态启停容器尺寸观察器并同步阴影。 */
function syncScrollObserver(): void {
  stopScrollObserver()
  syncScrollShadow()
  if (!hasStickyColumns.value || typeof ResizeObserver === 'undefined') return
  scrollObserver = new ResizeObserver(syncScrollShadow)
  if (scrollHost.value) scrollObserver.observe(scrollHost.value)
  if (tableHost.value) scrollObserver.observe(tableHost.value)
}

onMounted(syncScrollObserver)

onBeforeUnmount(stopScrollObserver)

watch(hasStickyColumns, syncScrollObserver, { flush: 'post' })

watch(
  () => [props.columns.length, props.rows.length, props.minWidth],
  syncScrollShadow,
  { flush: 'post' },
)
</script>

<template>
  <div
    ref="scrollHost"
    class="dt-table__scroll"
    :class="{
      'is-fill': fill,
      'is-scrolled-start': canScrollStart,
      'is-scrolled-end': canScrollEnd,
    }"
    @scroll.passive="syncScrollShadow"
  >
    <table
      ref="tableHost"
      class="dt-table"
      :class="{ 'is-fixed': fixedLayout }"
      :style="{ minWidth }"
      @mouseover="handleOverflowTitle"
    >
      <caption v-if="caption" class="dt-table__caption">
        {{
          caption
        }}
      </caption>
      <colgroup>
        <col
          v-for="column in columns"
          :key="column.key"
          :style="column.width ? { width: column.width } : undefined"
        />
      </colgroup>
      <thead>
        <tr>
          <th
            v-for="(column, col) in columns"
            :key="column.key"
            scope="col"
            :class="[`is-${column.align ?? 'left'}`, stickyClass(column, col)]"
            :aria-sort="ariaSort(column)"
            :aria-label="isHeaderHidden(column) ? column.label : undefined"
          >
            <span v-if="isHeaderHidden(column)" class="dt-table__hidden-label">
              {{ column.label }}
            </span>
            <slot :name="`header-${column.key}`" :column="column">
              <button
                v-if="column.sortable"
                type="button"
                class="dt-table__sort"
                :aria-label="isHeaderHidden(column) ? column.label : undefined"
                @click="onSort(column)"
              >
                <template v-if="!isHeaderHidden(column)">{{
                  column.label
                }}</template>
                <DtIcon
                  v-if="sort?.key === column.key"
                  class="dt-table__arrow"
                  :name="sort.desc ? 'chevron-down' : 'chevron-up'"
                  :size="12"
                />
              </button>
              <template v-else-if="!isHeaderHidden(column)">{{
                column.label
              }}</template>
            </slot>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, index) in rows" :key="row.id">
          <td
            v-for="(column, col) in columns"
            :key="column.key"
            :class="[`is-${column.align ?? 'left'}`, stickyClass(column, col)]"
          >
            <slot :name="`cell-${column.key}`" :row="row" :index="index">
              —
            </slot>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

@mixin opaque-fill($tint: null) {
  @if $tint {
    background:
      linear-gradient($tint, $tint),
      linear-gradient(var(--surface-panel), var(--surface-panel)),
      var(--surface-base);
  } @else {
    background:
      linear-gradient(var(--surface-panel), var(--surface-panel)),
      var(--surface-base);
  }
}

$row-hover: rgba(var(--accent-primary-rgb), 0.04);

.dt-table__scroll {
  overflow-x: auto;

  &.is-fill {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
}

.dt-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-body);
  line-height: 1.5;

  &.is-fixed {
    table-layout: fixed;
  }

  &:not(.is-fixed) :is(th, td) {
    max-width: 20rem;
  }

  &__hidden-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  &__caption {
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-subtle);
    text-align: left;
    font-size: var(--font-size-caption);
    color: var(--text-disabled);
  }

  th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 12px;
    @include opaque-fill;
    box-shadow: inset 0 -1px 0 var(--border-subtle);
    font-size: var(--font-size-compact);
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  td {
    padding: 10px 12px;
    border-bottom: 1px solid rgba(var(--accent-primary-rgb), 0.07);
    color: var(--text-secondary);
    vertical-align: middle;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  td.is-sticky-start,
  td.is-sticky-end {
    position: sticky;
    z-index: 1;
    @include opaque-fill;
  }

  .is-sticky-start {
    left: 0;
    box-shadow: inset -1px 0 0 var(--border-subtle);
  }

  .is-sticky-end {
    right: 0;
    box-shadow: inset 1px 0 0 var(--border-subtle);
  }

  th.is-sticky-start,
  th.is-sticky-end {
    z-index: 3;
  }

  th.is-sticky-start {
    box-shadow:
      inset -1px 0 0 var(--border-subtle),
      inset 0 -1px 0 var(--border-subtle);
  }

  th.is-sticky-end {
    box-shadow:
      inset 1px 0 0 var(--border-subtle),
      inset 0 -1px 0 var(--border-subtle);
  }

  tbody tr {
    td:not(.is-sticky-start, .is-sticky-end) {
      transition: background-color var(--motion-fast) ease;
    }

    &:hover td {
      background: $row-hover;
    }

    &:hover td.is-sticky-start,
    &:hover td.is-sticky-end {
      @include opaque-fill($row-hover);
    }

    &:last-child td {
      border-bottom: 0;
    }
  }

  .is-right {
    text-align: right;
  }

  .is-center {
    text-align: center;
  }

  .is-left {
    text-align: left;
  }

  &__sort {
    position: relative;
    display: inline-block;
    box-sizing: border-box;
    max-width: 100%;
    vertical-align: middle;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    white-space: nowrap;
    cursor: pointer;

    @include ctl.focus-ring;

    &:has(.dt-table__arrow) {
      min-height: 12px;
      padding-right: 16px;
    }

    &:hover {
      color: var(--text-secondary);
    }
  }

  &__arrow {
    position: absolute;
    right: 0;
    top: 50%;
    transform: translateY(-50%);
  }
}

.dt-table__scroll.is-scrolled-start {
  .is-sticky-start {
    box-shadow:
      inset -1px 0 0 var(--border-default),
      10px 0 14px -6px var(--fx-scrim);
  }

  th.is-sticky-start {
    box-shadow:
      inset -1px 0 0 var(--border-default),
      inset 0 -1px 0 var(--border-subtle),
      10px 0 14px -6px var(--fx-scrim);
  }
}

.dt-table__scroll.is-scrolled-end {
  .is-sticky-end {
    box-shadow:
      inset 1px 0 0 var(--border-default),
      -10px 0 14px -6px var(--fx-scrim);
  }

  th.is-sticky-end {
    box-shadow:
      inset 1px 0 0 var(--border-default),
      inset 0 -1px 0 var(--border-subtle),
      -10px 0 14px -6px var(--fx-scrim);
  }
}
</style>
