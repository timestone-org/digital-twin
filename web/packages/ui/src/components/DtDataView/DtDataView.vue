<script setup lang="ts" generic="TRow extends { id: string }">
/** @fileoverview 数据视图组件，支持表格与卡片两种展示模式及切换、选择和分页。 */
import { computed, h } from 'vue'
import type { FunctionalComponent } from 'vue'
import type {
  DtDataColumn,
  DtDataViewEmpty,
  DtDataViewMode,
  DtSegmentedOption,
  DtTableSort,
} from '@dt/contracts'
import DtCard from '../DtCard/DtCard.vue'
import DtCheckbox from '../DtCheckbox/DtCheckbox.vue'
import DtDataCard from './DtDataCard.vue'
import DtPageState from '../DtPageState/DtPageState.vue'
import DtPagination from '../DtPagination/DtPagination.vue'
import type { DtPaginationState } from '../DtPagination/pages'
import DtSegmented from '../DtSegmented/DtSegmented.vue'
import DtTable from '../DtTable/DtTable.vue'
import type { DtDataViewSelection } from './selection'

/** 数据视图的布局与展示配置。 */
export interface DtDataViewLayout {
  minWidth?: string | undefined
  /** 是否严格按列配置宽度排布表格。 */
  fixedLayout?: boolean | undefined
  /** 是否为表格视图包裹卡片外观。 */
  tableCard?: boolean | undefined
  /** 是否显示内置的视图切换器。 */
  toggle?: boolean | undefined
  /** 卡片视图每行最多展示的列数。 */
  cardColumns?: 1 | 2 | 3 | 4 | 'auto' | undefined
  /** 单张卡片的最小可读宽度。 */
  cardMinWidth?: string | undefined
  /** 是否填满父容器高度并在内部滚动。 */
  fill?: boolean | undefined
}

/**
 * 为可选卡片包裹选择态布局容器。
 * @param shellProps 外壳属性
 */
const CardShell: FunctionalComponent<{ selectable: boolean }> = (
  shellProps,
  { slots },
) =>
  shellProps.selectable
    ? h('div', { class: 'dt-data-view__selectable-card' }, slots.default?.())
    : slots.default?.()
CardShell.props = ['selectable']

const props = withDefaults(
  defineProps<{
    columns: readonly DtDataColumn[]
    rows: readonly TRow[]
    view: DtDataViewMode
    loading?: boolean | undefined
    error?: string | null | undefined
    sort?: DtTableSort | null | undefined
    /** 空态展示文案与图标配置。 */
    empty?: DtDataViewEmpty | undefined
    /** 视图布局与呈现选项。 */
    layout?: DtDataViewLayout | undefined
    /** 分页配置；未提供时不显示分页器。 */
    pagination?: DtPaginationState | null | undefined
    selection?: DtDataViewSelection<TRow> | undefined
  }>(),
  {
    loading: false,
    error: null,
    sort: null,
    empty: undefined,
    layout: undefined,
    pagination: null,
    selection: undefined,
  },
)

/** 仅在无现有数据时显示整块首次加载态。 */
const isFirstLoad = computed(() => props.loading && props.rows.length === 0)

const empty = computed(() => ({
  title: props.empty?.title ?? '暂无数据',
  hint: props.empty?.hint,
  icon: props.empty?.icon,
}))

/**
 * 返回给定值或缺失时的回退默认值。
 * @param given 传入的值
 * @param fallback 默认回退值
 */
function orDefault<T>(given: T | undefined, fallback: T): T {
  return given ?? fallback
}

const layout = computed(() => {
  const given: DtDataViewLayout = props.layout ?? {}
  return {
    minWidth: orDefault(given.minWidth, '52rem'),
    fixedLayout: orDefault(given.fixedLayout, false),
    tableCard: orDefault(given.tableCard, true),
    toggle: orDefault(given.toggle, true),
    cardColumns: orDefault(given.cardColumns, 2),
    cardMinWidth: orDefault(given.cardMinWidth, '18rem'),
    fill: orDefault(given.fill, true),
  }
})

const emit = defineEmits<{
  'update:view': [value: DtDataViewMode]
  'update:sort': [value: DtTableSort]
  'update:page': [value: number]
  'update:size': [value: number]
  retry: []
  'update:selectedIds': [value: string[]]
}>()

// 内置多选列定义
const SELECTION_COLUMN: DtDataColumn = {
  key: '__selection',
  label: '选择',
  width: '3rem',
}
/**
 * 为未指定固定方向的操作列设置右侧固定。
 * @param column 数据列定义
 */
function withActionsSticky(column: DtDataColumn): DtDataColumn {
  if (column.card !== 'actions' || column.sticky !== undefined) return column
  return { ...column, sticky: 'end' }
}

const tableColumns = computed(() => {
  const columns = props.columns.map(withActionsSticky)
  return props.selection ? [SELECTION_COLUMN, ...columns] : columns
})
const selectedIds = computed(() => new Set(props.selection?.selectedIds ?? []))
const pageIds = computed(() => props.rows.map((row) => row.id))
const selectionLocked = computed(
  () =>
    props.loading || props.selection?.disabled === true || Boolean(props.error),
)
const pageSelection = computed(() => {
  const count = pageIds.value.filter((id) => selectedIds.value.has(id)).length
  return {
    all: count > 0 && count === pageIds.value.length,
    some: count > 0 && count < pageIds.value.length,
  }
})

/**
 * 批量更新当前页指定记录的选中状态。
 * @param ids 待更新的记录标识集合
 * @param isSelected 目标选中状态
 */
function updateSelection(ids: readonly string[], isSelected: boolean): void {
  const selection = props.selection
  if (selection === undefined || selectionLocked.value) return
  const next = new Set(selection.selectedIds)
  const visible = new Set(pageIds.value)
  let changed = false
  for (const id of ids) {
    if (!visible.has(id) || next.has(id) === isSelected) continue
    changed = true
    if (isSelected) next.add(id)
    else next.delete(id)
  }
  if (changed) emit('update:selectedIds', [...next])
}

/**
 * 切换当前页全部记录的选中状态。
 * @param isSelected 目标选中状态
 */
function selectPage(isSelected: boolean): void {
  updateSelection(pageIds.value, isSelected)
}

/**
 * 生成指定数据行选择框的可访问名称。
 * @param row 目标数据行
 */
function selectionLabel(row: TRow): string {
  return `选择 ${props.selection?.rowLabel?.(row) ?? row.id}`
}

defineSlots<{
  toolbar?: () => unknown
  summary?: () => unknown
  pagination?: () => unknown
  /** 自定义卡片视图的单卡内容插槽。 */
  card?: (props: { row: TRow; index: number }) => unknown
  [key: `cell-${string}`]: (props: { row: TRow; index: number }) => unknown
}>()

// 视图切换分段选项
const VIEW_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'table', label: '表格视图', icon: 'table', iconOnly: true },
  { value: 'card', label: '卡片视图', icon: 'layout-grid', iconOnly: true },
]

/**
 * 生成指定列对应的单元格插槽名称。
 * @param key 列标识
 */
function cellSlot(key: string): `cell-${string}` {
  return `cell-${key}`
}

/**
 * 校验并派发视图切换模式。
 * @param value 切换后的视图标识
 */
function onView(value: string): void {
  if (value === 'table' || value === 'card') emit('update:view', value)
}

const titleColumn = computed(() =>
  props.columns.find((column) => column.card === 'title'),
)
const metaColumns = computed(() =>
  props.columns.filter((column) => column.card === 'meta'),
)
const actionsColumn = computed(() =>
  props.columns.find((column) => column.card === 'actions'),
)
/** 筛选展示在卡片正文中的字段列。 */
const fieldColumns = computed(() =>
  props.columns.filter(
    (column) => column.card === undefined || column.card === 'field',
  ),
)
</script>

<template>
  <div class="dt-data-view" :class="{ 'is-fill': layout.fill }">
    <div
      v-if="
        $slots.toolbar ||
        $slots.summary ||
        layout.toggle ||
        (selection && view === 'card')
      "
      class="dt-data-view__bar"
    >
      <div
        v-if="$slots.toolbar || (selection && view === 'card')"
        class="dt-data-view__toolbar"
      >
        <div
          v-if="selection && view === 'card'"
          class="dt-data-view__selection-control"
        >
          <DtCheckbox
            :model-value="pageSelection.all"
            :indeterminate="pageSelection.some"
            :label="selection.selectAllLabel ?? '选择本页'"
            :aria-label="selection.selectAllLabel ?? '选择本页'"
            :disabled="selectionLocked || rows.length === 0"
            @update:model-value="selectPage"
          />
        </div>
        <slot name="toolbar" />
      </div>
      <div class="dt-data-view__aside">
        <slot name="summary" />
        <DtSegmented
          v-if="layout.toggle"
          :model-value="view"
          :options="VIEW_OPTIONS"
          aria-label="切换展示方式"
          @update:model-value="onView"
        />
      </div>
    </div>

    <component
      :is="layout.tableCard ? DtCard : 'div'"
      v-if="view === 'table'"
      class="dt-data-view__panel"
      :padding="layout.tableCard ? 'none' : undefined"
    >
      <DtPageState
        :loading="isFirstLoad"
        :error="error"
        :empty="rows.length === 0"
        :empty-title="empty.title"
        :empty-hint="empty.hint"
        :empty-icon="empty.icon"
        @retry="emit('retry')"
      >
        <DtTable
          :columns="tableColumns"
          :rows="rows"
          :sort="sort"
          :min-width="layout.minWidth"
          :fixed-layout="layout.fixedLayout"
          :fill="layout.fill"
          :hidden-header-keys="selection ? ['__selection'] : undefined"
          @update:sort="emit('update:sort', $event)"
        >
          <template v-if="selection" #header-__selection>
            <DtCheckbox
              :model-value="pageSelection.all"
              :indeterminate="pageSelection.some"
              :aria-label="selection.selectAllLabel ?? '选择本页'"
              :title="selection.selectAllLabel ?? '选择本页'"
              :disabled="selectionLocked || rows.length === 0"
              @update:model-value="selectPage"
            />
          </template>
          <template v-if="selection" #cell-__selection="{ row }">
            <DtCheckbox
              :model-value="selectedIds.has(row.id)"
              :aria-label="selectionLabel(row)"
              :disabled="selectionLocked"
              @update:model-value="updateSelection([row.id], $event)"
            />
          </template>
          <template
            v-for="column in columns"
            :key="column.key"
            #[cellSlot(column.key)]="cell"
          >
            <slot :name="`cell-${column.key}`" v-bind="cell">—</slot>
          </template>
        </DtTable>
      </DtPageState>
    </component>

    <DtPageState
      v-else
      :loading="isFirstLoad"
      :error="error"
      :empty="rows.length === 0"
      :empty-title="empty.title"
      :empty-hint="empty.hint"
      :empty-icon="empty.icon"
      @retry="emit('retry')"
    >
      <div
        class="dt-data-view__grid"
        :class="`is-cols-${layout.cardColumns}`"
        :style="{ '--dt-card-min': layout.cardMinWidth }"
      >
        <template v-for="(row, index) in rows" :key="row.id">
          <CardShell :selectable="selection !== undefined">
            <div
              v-if="selection"
              class="dt-data-view__card-select"
              @click.stop
              @keydown.stop
            >
              <DtCheckbox
                :model-value="selectedIds.has(row.id)"
                :aria-label="selectionLabel(row)"
                :disabled="selectionLocked"
                @update:model-value="updateSelection([row.id], $event)"
              />
            </div>
            <slot name="card" :row="row" :index="index">
              <DtDataCard
                :title-column="titleColumn"
                :meta-columns="metaColumns"
                :actions-column="actionsColumn"
                :field-columns="fieldColumns"
              >
                <template
                  v-for="column in columns"
                  :key="column.key"
                  #[cellSlot(column.key)]
                >
                  <slot :name="`cell-${column.key}`" :row="row" :index="index"
                    >—</slot
                  >
                </template>
              </DtDataCard>
            </slot>
          </CardShell>
        </template>
      </div>
    </DtPageState>

    <slot name="pagination">
      <DtPagination
        v-if="pagination && pagination.total > 0"
        class="dt-data-view__pager"
        :page="pagination.page"
        :size="pagination.size"
        :total="pagination.total"
        :size-options="pagination.sizeOptions"
        @update:page="emit('update:page', $event)"
        @update:size="emit('update:size', $event)"
      />
    </slot>
  </div>
</template>

<style scoped lang="scss">
@use './data-view';
</style>
