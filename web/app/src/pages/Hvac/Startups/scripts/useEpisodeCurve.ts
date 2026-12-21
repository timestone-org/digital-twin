/** @fileoverview 单次开机事件温湿度过程曲线的数据加载与序列转换逻辑。 */
import { ref, type Ref } from 'vue'
import type {
  AcMetric,
  RawSample,
  ShutdownEpisode,
  StartupEpisode,
} from '@dt/contracts'
import type { DtChartPoint, DtChartSeries } from '@dt/ui'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { shutdownCurveWindow } from './shutdownView'
import { curveWindow } from './startupView'

const CURVE_METRICS = ['workshop_temp_avg', 'workshop_humidity_avg'] as const // 曲线展示的核心温湿度指标键

/** 单次开机事件曲线控制器对外契约。 */
export interface EpisodeCurve {
  series: Ref<DtChartSeries[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  load: (
    acUnitId: string,
    episode: StartupEpisode | ShutdownEpisode,
    metrics: readonly AcMetric[],
  ) => Promise<void>
  reset: () => void
}

/** 曲线加载器的内部可变状态集合。 */
interface CurveState {
  series: Ref<DtChartSeries[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  raced: RacedFetch
}

/** 创建开机事件下钻曲线加载控制器。 */
export function useEpisodeCurve(): EpisodeCurve {
  const state: CurveState = {
    series: ref<DtChartSeries[]>([]),
    loading: ref(false),
    error: ref<string | null>(null),
    raced: useRacedFetch(),
  }
  return {
    series: state.series,
    loading: state.loading,
    error: state.error,
    load: (acUnitId, episode, metrics) =>
      load(state, acUnitId, episode, metrics),
    reset: () => {
      state.series.value = []
      state.error.value = null
    },
  }
}

/**
 * 从单条采样记录中提取指定指标的时间序列数据点。
 * @param sample 原始采样记录
 * @param key 指标键名
 */
function toPoint(sample: RawSample, key: string): DtChartPoint {
  const { ts, ...rest } = sample
  const readings: Record<string, number | null> = rest
  return [ts, readings[key] ?? null]
}

/**
 * 将采样列表转换为图表所需的指标序列集合。
 * @param samples 原始采样列表
 * @param metrics 指标元数据目录
 */
function toSeries(
  samples: readonly RawSample[],
  metrics: readonly AcMetric[],
): DtChartSeries[] {
  const catalog = new Map(metrics.map((item) => [item.key, item]))
  return CURVE_METRICS.map((key) => {
    const found = catalog.get(key)
    return {
      key,
      name: found?.name ?? key,
      unit: found?.unit ?? '',
      axis: found?.group ?? key,
      points: samples.map((sample) => toPoint(sample, key)),
    }
  })
}

function resolveWindow(episode: StartupEpisode | ShutdownEpisode): {
  from: string
  to: string
} {
  return 'lost_at' in episode
    ? shutdownCurveWindow(episode)
    : curveWindow(episode)
}

/**
 * 按指定空调与开关机事件时间窗加载温湿度曲线数据。
 * @param state 曲线状态
 * @param acUnitId 空调 ID
 * @param episode 目标开关机事件
 * @param metrics 指标元数据目录
 */
async function load(
  state: CurveState,
  acUnitId: string,
  episode: StartupEpisode | ShutdownEpisode,
  metrics: readonly AcMetric[],
): Promise<void> {
  state.loading.value = true
  const window = resolveWindow(episode)
  await state.raced.run(
    () => hvac.listRawSamples(acUnitId, { ...window, limit: 200 }),
    {
      ok: (page) => {
        state.series.value = toSeries(page.items, metrics)
        state.error.value = null
      },
      fail: (caught) => {
        state.error.value = describeError(caught)
        state.series.value = []
      },
      settled: () => (state.loading.value = false),
    },
  )
}
