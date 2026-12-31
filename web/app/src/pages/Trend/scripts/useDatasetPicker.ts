/** @fileoverview 趋势分析页数据台账选择器状态与台账列表、列定义加载编排。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import type {
  DatasetColumn,
  DatasetTableSummary,
  DtSelectOption,
} from '@dt/contracts'

import { getDatasetTable, listDatasetTables } from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

const TABLE_PAGE_SIZE = 200 // 单页拉取的台账数量上限

/** 数据台账选择器对外暴露的状态与操作接口。 */
export interface DatasetPicker {
  tables: Ref<DatasetTableSummary[]>
  options: ComputedRef<DtSelectOption[]>
  tableId: Ref<string>
  columns: Ref<DatasetColumn[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 链接指定的台账不存在时的提示文案。 */
  missingLink: Ref<string | null>
  /** 加载台账列表并按指定 ID 预选。 */
  load: (wantedId: string | null) => Promise<void>
  /** 切换选中台账并加载其列定义。 */
  select: (id: string) => Promise<void>
  dispose: () => void
}

/** 台账选择器内部响应式状态。 */
interface PickerState {
  tables: Ref<DatasetTableSummary[]>
  tableId: Ref<string>
  columns: Ref<DatasetColumn[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  missingLink: Ref<string | null>
}

/** 创建初始化的台账选择器状态。 */
function createState(): PickerState {
  return {
    tables: ref<DatasetTableSummary[]>([]),
    tableId: ref(''),
    columns: ref<DatasetColumn[]>([]),
    loading: ref(false),
    error: ref<string | null>(null),
    missingLink: ref<string | null>(null),
  }
}

/**
 * 切换选中台账并拉取对应列定义。
 * @param state 选择器状态
 * @param raced 竞态请求控制器
 * @param id 目标台账 ID
 */
async function selectTable(
  state: PickerState,
  raced: RacedFetch,
  id: string,
): Promise<void> {
  state.tableId.value = id
  state.columns.value = []
  state.error.value = null
  if (id === '') return
  state.loading.value = true
  await raced.run(() => getDatasetTable(id), {
    ok: (table) => {
      state.columns.value = table.columns
      state.error.value = null
    },
    fail: (caught) => (state.error.value = describeError(caught)),
    settled: () => (state.loading.value = false),
  })
}

/**
 * 拉取台账列表并根据可选预选 ID 选中目标台账。
 * @param state 选择器状态
 * @param listing 列表请求的竞态控制器
 * @param detail 详情请求的竞态控制器
 * @param wantedId 预选台账 ID；未指定时为 null
 */
async function loadTables(
  state: PickerState,
  listing: RacedFetch,
  detail: RacedFetch,
  wantedId: string | null,
): Promise<void> {
  state.loading.value = true
  let isListed = false
  await listing.run(
    () => listDatasetTables({ page: 1, size: TABLE_PAGE_SIZE }),
    {
      ok: (page) => {
        state.tables.value = page.items
        state.error.value = null
        isListed = true
      },
      fail: (caught) => {
        state.error.value = describeError(caught)
        state.tables.value = []
      },
      settled: () => (state.loading.value = false),
    },
  )
  if (!isListed) return
  const found = state.tables.value.some((table) => table.id === wantedId)
  if (wantedId !== null && !found) {
    state.missingLink.value = '链接指定的台账不存在或已删除，请重新选择。'
    return
  }
  const fallback = wantedId ?? state.tables.value[0]?.id ?? ''
  if (fallback !== '') await selectTable(state, detail, fallback)
}

/** 提供趋势分析页的数据台账选择与列加载能力。 */
export function useDatasetPicker(): DatasetPicker {
  const state = createState()
  const listing = useRacedFetch()
  const detail = useRacedFetch()

  return {
    ...state,
    options: computed<DtSelectOption[]>(() =>
      state.tables.value.map((table) => ({
        value: table.id,
        label: table.name,
      })),
    ),
    load: (wantedId) => loadTables(state, listing, detail, wantedId),
    select: (id) => selectTable(state, detail, id),
    dispose: () => {
      listing.cancel()
      detail.cancel()
    },
  }
}
