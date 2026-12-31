/** @fileoverview 管理空调原始数据聚合曲线的加载状态、序列数据与错误状态。 */
import { ref, type Ref } from 'vue'
import type { AcMetric, RawSeries } from '@dt/contracts'
import type { DtChartSeries } from '@dt/ui'

import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { toChartSeries } from './acDataQuery'
import { describeAcDataError, type AcDataProblem } from './acDataError'

/** 原始数据聚合曲线视图状态与加载入口。 */
export interface RawSeriesView {
  series: Ref<DtChartSeries[]>
  intervalMinutes: Ref<number>
  loading: Ref<boolean>
  problem: Ref<AcDataProblem | null>
  load: (metrics: readonly AcMetric[]) => Promise<void>
}

/** 聚合曲线内部共享状态容器。 */
interface SeriesState {
  fetcher: () => Promise<RawSeries>
  series: Ref<DtChartSeries[]>
  intervalMinutes: Ref<number>
  loading: Ref<boolean>
  problem: Ref<AcDataProblem | null>
  raced: RacedFetch
}

/**
 * 创建聚合曲线加载状态管理对象。
 * @param fetcher 获取聚合序列的异步函数
 */
export function useRawSeries(fetcher: () => Promise<RawSeries>): RawSeriesView {
  const state: SeriesState = {
    fetcher,
    series: ref<DtChartSeries[]>([]),
    intervalMinutes: ref(0),
    loading: ref(false),
    problem: ref<AcDataProblem | null>(null),
    raced: useRacedFetch(),
  }
  return {
    series: state.series,
    intervalMinutes: state.intervalMinutes,
    loading: state.loading,
    problem: state.problem,
    load: (metrics) => load(state, metrics),
  }
}

/**
 * 执行一次聚合曲线加载并更新视图状态。
 * @param state 聚合曲线状态容器
 * @param metrics 指标目录
 */
async function load(
  state: SeriesState,
  metrics: readonly AcMetric[],
): Promise<void> {
  state.loading.value = true
  await state.raced.run(state.fetcher, {
    ok: (found) => {
      state.series.value = toChartSeries(found, metrics)
      state.intervalMinutes.value = found.interval_minutes
      state.problem.value = null
    },
    fail: (caught) => {
      state.problem.value = describeAcDataError(caught)
      state.series.value = []
    },
    settled: () => (state.loading.value = false),
  })
}
