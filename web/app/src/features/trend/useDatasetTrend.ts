/**
 * @fileoverview 台账趋势查询状态管理组合式函数，负责序列勾选、范围校验、竞态请求控制与截断提示。
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

import type { DatasetColumn, DatasetSeriesPoint } from '@dt/contracts'
import type { DtChartSeries } from '@dt/ui'

import { getDatasetSeries } from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import {
  columnTrendItems,
  countTrendPoints,
  datasetChartSeries,
  isQueryDirty,
  numericTrendColumns,
  seedTrendSelection,
  toggleTrendKey,
  trendChoiceKey,
  truncationHint,
  type TrendItem,
} from './trendSeries'
import {
  defaultTrendRange,
  resolveTrendRange,
  toIsoWindow,
  type TrendRangeValue,
} from './trendRange'

/** 台账趋势对外响应式状态与操作接口。 */
export interface DatasetTrend {
  items: ComputedRef<TrendItem[]>
  selected: Ref<string[]>
  range: Ref<TrendRangeValue>
  series: ComputedRef<DtChartSeries[]>
  hasQueried: Ref<boolean>
  pointCount: ComputedRef<number>
  loading: Ref<boolean>
  /** 查询失败提示文案；无错误时为 null。 */
  failure: Ref<string | null>
  /** 当前勾选或查询条件是否需重新查询。 */
  dirty: ComputedRef<boolean>
  /** 结果截断提示文案；未截断时为 null。 */
  truncation: ComputedRef<string | null>
  toggle: (key: string) => void
  /** 清空全部勾选。 */
  clear: () => void
  query: () => Promise<void>
  /** 取消在途查询请求。 */
  dispose: () => void
}

/** 台账趋势内部查询状态集合。 */
interface TrendState {
  fetched: Ref<Record<string, DatasetSeriesPoint[]>>
  hasQueried: Ref<boolean>
  /** 上次成功查询的范围指纹；未查询过时为 null。 */
  queriedRange: Ref<string | null>
  isTruncated: Ref<boolean>
  limit: Ref<number>
  loading: Ref<boolean>
  failure: Ref<string | null>
}

/** 创建台账趋势初始查询状态。 */
function createState(): TrendState {
  return {
    fetched: ref<Record<string, DatasetSeriesPoint[]>>({}),
    hasQueried: ref(false),
    queriedRange: ref<string | null>(null),
    isTruncated: ref(false),
    limit: ref(0),
    loading: ref(false),
    failure: ref<string | null>(null),
  }
}

/**
 * 按当前勾选列与时间范围执行趋势查询并更新状态。
 * @param state 趋势状态集合
 * @param raced 竞态请求守卫
 * @param tableId 台账 ID
 * @param keys 待查询列键名
 * @param range 时间范围取值
 */
async function runQuery(
  state: TrendState,
  raced: RacedFetch,
  tableId: string,
  keys: readonly string[],
  range: TrendRangeValue,
): Promise<void> {
  const asked = trendChoiceKey(range)
  const resolved = resolveTrendRange(range)
  const window = resolved.window
  if (keys.length === 0 || window === null) return
  state.loading.value = true
  state.failure.value = null
  await raced.run(
    (signal) => getDatasetSeries(tableId, keys, toIsoWindow(window), signal),
    {
      ok: (result) => {
        state.fetched.value = result.series
        state.isTruncated.value = result.is_truncated
        state.limit.value = result.limit
        state.hasQueried.value = true
        state.queriedRange.value = asked
      },
      fail: (caught) => {
        state.failure.value = describeError(caught)
        state.fetched.value = {}
        state.hasQueried.value = false
        state.queriedRange.value = null
        state.isTruncated.value = false
      },
      settled: () => (state.loading.value = false),
    },
  )
}

/**
 * 创建绑定指定台账与列定义的趋势查询组合式实例。
 * @param tableId 返回当前台账 ID 的函数
 * @param columns 返回当前台账列定义的函数
 */
export function useDatasetTrend(
  tableId: () => string,
  columns: () => readonly DatasetColumn[],
): DatasetTrend {
  const items = computed(() => columnTrendItems(numericTrendColumns(columns())))
  const selected = ref<string[]>(seedTrendSelection(items.value))
  const range = ref<TrendRangeValue>(defaultTrendRange())
  const state = createState()
  const raced = useRacedFetch()

  watch(items, (next, prev) => {
    if (
      prev.length === 0 &&
      selected.value.length === 0 &&
      !state.hasQueried.value
    ) {
      selected.value = seedTrendSelection(next)
      void runQuery(state, raced, tableId(), selected.value, range.value)
    }
  })

  const series = computed(() =>
    datasetChartSeries(state.fetched.value, items.value, selected.value),
  )

  return {
    items,
    selected,
    range,
    series,
    hasQueried: state.hasQueried,
    pointCount: computed(() => countTrendPoints(series.value)),
    loading: state.loading,
    failure: state.failure,
    dirty: computed(() =>
      isQueryDirty(state.fetched.value, selected.value, {
        queried: state.queriedRange.value,
        current: trendChoiceKey(range.value),
      }),
    ),
    truncation: computed(() =>
      state.isTruncated.value
        ? truncationHint('earlier', state.limit.value)
        : null,
    ),
    toggle: (key) => {
      selected.value = toggleTrendKey(selected.value, key)
    },
    clear: () => (selected.value = []),
    query: () => runQuery(state, raced, tableId(), selected.value, range.value),
    dispose: raced.cancel,
  }
}
