/**
 * @fileoverview 趋势分析页「点位历史」这一面的取数：搜点位、筛点位、勾点位、
 * 取一段分桶读数。一次查询要动的那几格与动它们的三件事在 `pointTrendState`。
 *
 * ⚠ 勾选与搜索结果是两份东西：搜完下一个关键字，已经勾上的点位仍要留在清单里，
 * 否则用户会以为自己取消了勾选，而图上那条线还在。
 * 默认筛选正在归档的点位；从详情带来的已选点位始终保留。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import type { CollectPoint } from '@dt/contracts'
import type { DtChartSeries } from '@dt/ui'

import { usePointPicker, type PointPicker } from '@/composables/usePointPicker'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  TREND_BUCKET_AUTO,
  type TrendBucket,
} from '@/features/trend/trendBucket'
import type { TrendItem } from '@/features/trend/trendSeries'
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

/** 进来先看哪一档折算。平均是唯一一档对温度、压力这类瞬时量说得通的。 */
const DEFAULT_AGGREGATE = 'avg'

export interface PointTrend {
  picker: PointPicker
  /** 只看开了归档的点位。 */
  drawableOnly: Ref<boolean>
  items: ComputedRef<TrendItem[]>
  selected: ComputedRef<string[]>
  range: Ref<TrendRangeValue>
  aggregate: Ref<string>
  /** 取点间隔，`auto` 即跟着时间范围走。 */
  interval: Ref<string>
  series: ComputedRef<DtChartSeries[]>
  /** 这次取数真正用的桶宽；还没查过是 null。 */
  bucket: Ref<TrendBucket | null>
  loading: Ref<boolean>
  failure: Ref<string | null>
  dirty: ComputedRef<boolean>
  truncation: ComputedRef<string | null>
  toggle: (key: string) => void
  /** 一次取消全部勾选。 */
  clear: () => void
  query: () => Promise<void>
  selectPoint: (point: CollectPoint) => void
  dispose: () => void
}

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

export function usePointTrend(): PointTrend {
  const picker = usePointPicker()
  const state = createPointState()
  const selection = useChosenPoints(state, picker)
  const range = ref<TrendRangeValue>(defaultTrendRange())
  const aggregate = ref(DEFAULT_AGGREGATE)
  const interval = ref(TREND_BUCKET_AUTO)
  const raced = useRacedFetch()
  const choice = (): PointQueryChoice => ({
    range: range.value,
    aggregate: aggregate.value,
    interval: interval.value,
  })
  return {
    picker,
    ...selection,
    range,
    aggregate,
    interval,
    bucket: state.bucket,
    series: computed(() =>
      pointSeries(state, selection.items.value, selection.selected.value),
    ),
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
