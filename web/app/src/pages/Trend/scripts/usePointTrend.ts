/** @fileoverview 趋势分析页点位历史组合式逻辑，负责点位选择、条件管理、趋势查询与资源清理。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import type { CollectPoint } from '@dt/contracts'
import type { DtChartSeries } from '@dt/ui'

import { usePointPicker, type PointPicker } from '@/composables/usePointPicker'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  TREND_BUCKET_AUTO,
  type TrendBucket,
} from '@/features/trend/trendBucket'
import { countTrendPoints, type TrendItem } from '@/features/trend/trendSeries'
import {
  defaultTrendRange,
  type TrendRangeValue,
} from '@/features/trend/trendRange'
import { distinctPointLabels, toTrendItem } from './pointTrendData'
import {
  createPointState,
  listedItems,
  nextChosen,
  pointDirty,
  pointSeries,
  pointTruncation,
  runPointQuery,
  type PointQueryChoice,
  type PointState,
} from './pointTrendState'

const DEFAULT_AGGREGATE = 'avg' // 默认聚合方式

/** 点位历史趋势对外暴露的状态与操作接口。 */
export interface PointTrend {
  picker: PointPicker
  /** 是否仅显示已启用归档的点位。 */
  drawableOnly: Ref<boolean>
  items: ComputedRef<TrendItem[]>
  selected: ComputedRef<string[]>
  range: Ref<TrendRangeValue>
  aggregate: Ref<string>
  /** 聚合间隔标识。 */
  interval: Ref<string>
  series: ComputedRef<DtChartSeries[]>
  hasQueried: Ref<boolean>
  pointCount: ComputedRef<number>
  /** 当前查询实际使用的聚合桶配置；未查询时为 null。 */
  bucket: Ref<TrendBucket | null>
  loading: Ref<boolean>
  failure: Ref<string | null>
  dirty: ComputedRef<boolean>
  truncation: ComputedRef<string | null>
  toggle: (key: string) => void
  /** 清空全部已选点位。 */
  clear: () => void
  query: () => Promise<void>
  selectPoint: (point: CollectPoint) => void
  dispose: () => void
}

/**
 * 管理已勾选点位列表、清单筛选与展示标签。
 * @param state 查询状态集合
 * @param picker 点位选择器实例
 */
function useChosenPoints(state: PointState, picker: PointPicker) {
  const drawableOnly = ref(true)
  const selected = computed(() => state.chosen.value.map((item) => item.key))
  const catalog = computed(() =>
    listedItems(
      state.chosen.value,
      picker.items.value.map(toTrendItem).sort((a, b) => {
        const source = state.chosen.value[0]?.sourceId
        return Number(b.sourceId === source) - Number(a.sourceId === source)
      }),
      drawableOnly.value,
    ),
  )
  return {
    drawableOnly,
    selected,
    items: computed(() =>
      distinctPointLabels(catalog.value, picker.sourceName),
    ),
    toggle: (key: string) => {
      state.chosen.value = nextChosen(catalog.value, selected.value, key)
    },
    selectPoint: (point: CollectPoint) => {
      state.chosen.value = [toTrendItem(point)]
    },
    clear: () => {
      state.chosen.value = []
    },
  }
}

/** 提供点位历史趋势的搜索、选择、查询与销毁能力。 */
export function usePointTrend(): PointTrend {
  const picker = usePointPicker()
  const state = createPointState()
  const selection = useChosenPoints(state, picker)
  const range = ref<TrendRangeValue>(defaultTrendRange())
  const aggregate = ref(DEFAULT_AGGREGATE)
  const interval = ref(TREND_BUCKET_AUTO)
  const raced = useRacedFetch()
  /** 组装当前查询条件快照。 */
  const choice = (): PointQueryChoice => ({
    range: range.value,
    aggregate: aggregate.value,
    interval: interval.value,
  })
  const series = computed(() =>
    pointSeries(state, selection.items.value, selection.selected.value),
  )
  return {
    picker,
    ...selection,
    range,
    aggregate,
    interval,
    bucket: state.bucket,
    series,
    hasQueried: state.hasQueried,
    pointCount: computed(() => countTrendPoints(series.value)),
    loading: state.loading,
    failure: state.failure,
    dirty: computed(() =>
      pointDirty(state, selection.selected.value, choice()),
    ),
    truncation: computed(() => pointTruncation(state)),
    query: () => runPointQuery(state, raced, choice()),
    dispose: () => {
      picker.dispose()
      raced.cancel()
    },
  }
}
