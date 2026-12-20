/** @fileoverview 点位历史趋势查询状态结构以及查询执行、截断提示、曲线生成与勾选项维护函数。 */
import { ref, type Ref } from 'vue'

import type { HistoryPoint } from '@dt/contracts'
import type { DtChartSeries } from '@dt/ui'

import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'
import {
  bucketTruncationHint,
  type TrendBucket,
} from '@/features/trend/trendBucket'
import {
  isQueryDirty,
  pointChartSeries,
  toggleTrendKey,
  trendChoiceKey,
  type TrendItem,
} from '@/features/trend/trendSeries'
import {
  resolveTrendRange,
  type TrendRangeValue,
} from '@/features/trend/trendRange'
import { readPointReadings } from './pointTrendData'

/** 点位历史趋势查询的响应式状态集合。 */
export interface PointState {
  chosen: Ref<TrendItem[]>
  fetched: Ref<Record<string, HistoryPoint[]>>
  hasQueried: Ref<boolean>
  /** 上一次成功查询的条件标识；未查询时为 null。 */
  queriedChoice: Ref<string | null>
  bucket: Ref<TrendBucket | null>
  isTruncated: Ref<boolean>
  loading: Ref<boolean>
  failure: Ref<string | null>
}

/** 创建初始化的点位趋势查询状态集合。 */
export function createPointState(): PointState {
  return {
    chosen: ref<TrendItem[]>([]),
    fetched: ref<Record<string, HistoryPoint[]>>({}),
    hasQueried: ref(false),
    queriedChoice: ref<string | null>(null),
    bucket: ref<TrendBucket | null>(null),
    isTruncated: ref(false),
    loading: ref(false),
    failure: ref<string | null>(null),
  }
}

/** 点位趋势查询条件选项。 */
export interface PointQueryChoice {
  range: TrendRangeValue
  aggregate: string
  /** 聚合间隔标识。 */
  interval: string
}

/**
 * 执行一次点位趋势查询并更新状态。
 * @param state 查询状态集合
 * @param raced 竞态请求控制器
 * @param choice 当前查询条件
 */
export async function runPointQuery(
  state: PointState,
  raced: RacedFetch,
  choice: PointQueryChoice,
): Promise<void> {
  const wanted = [...state.chosen.value]
  const asked = trendChoiceKey(choice)
  const window = resolveTrendRange(choice.range).window
  if (wanted.length === 0 || window === null) return
  state.loading.value = true
  state.failure.value = null
  await raced.run(
    (signal) =>
      readPointReadings(
        {
          wanted,
          fromMs: window.fromMs,
          toMs: window.toMs,
          aggregate: choice.aggregate,
          interval: choice.interval,
        },
        signal,
      ),
    {
      ok: (result) => {
        const next: Record<string, HistoryPoint[]> = {}
        for (const one of result.readings) next[one.key] = one.points
        state.fetched.value = next
        state.bucket.value = result.bucket
        state.isTruncated.value = result.isTruncated
        state.hasQueried.value = true
        state.queriedChoice.value = asked
      },
      fail: (caught) => {
        state.failure.value = describeError(caught)
        state.fetched.value = {}
        state.hasQueried.value = false
        state.queriedChoice.value = null
        state.isTruncated.value = false
      },
      settled: () => (state.loading.value = false),
    },
  )
}

/**
 * 生成结果截断提示文案；未截断时返回 null。
 * @param state 查询状态集合
 */
export function pointTruncation(state: PointState): string | null {
  const bucket = state.bucket.value
  if (!state.isTruncated.value || bucket === null) return null
  return bucketTruncationHint(bucket)
}

/**
 * 根据已查询数据生成待绘制的趋势曲线系列。
 * @param state 查询状态集合
 * @param items 点位清单
 * @param selected 当前勾选的点位键列表
 */
export function pointSeries(
  state: PointState,
  items: readonly TrendItem[],
  selected: readonly string[],
): DtChartSeries[] {
  return pointChartSeries(state.fetched.value, items, selected)
}

/**
 * 判断当前勾选或查询条件是否与上次查询结果不一致。
 * @param state 查询状态集合
 * @param selected 当前勾选的点位键列表
 * @param choice 当前查询条件
 */
export function pointDirty(
  state: PointState,
  selected: readonly string[],
  choice: PointQueryChoice,
): boolean {
  return isQueryDirty(state.fetched.value, selected, {
    queried: state.queriedChoice.value,
    current: trendChoiceKey(choice),
  })
}

/**
 * 合并已勾选项与筛选后的搜索结果，确保已勾选项始终保留在清单前部。
 * @param chosen 已勾选的点位项列表
 * @param found 搜索结果点位项列表
 * @param drawableOnly 是否仅保留已启用归档的点位
 */
export function listedItems(
  chosen: readonly TrendItem[],
  found: readonly TrendItem[],
  drawableOnly: boolean,
): TrendItem[] {
  const picked = new Set(chosen.map((item) => item.key))
  return [
    ...chosen,
    ...found.filter(
      (item) => !picked.has(item.key) && (!drawableOnly || item.isDrawable),
    ),
  ]
}

/**
 * 切换指定点位键的勾选状态并返回更新后的已选项列表。
 * @param items 当前点位清单
 * @param selected 当前已选点位键列表
 * @param key 切换勾选的点位键
 */
export function nextChosen(
  items: readonly TrendItem[],
  selected: readonly string[],
  key: string,
): TrendItem[] {
  const catalog = new Map(items.map((item) => [item.key, item]))
  return toggleTrendKey(selected, key).flatMap((wanted) => {
    const found = catalog.get(wanted)
    return found === undefined ? [] : [found]
  })
}
