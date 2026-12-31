/**
 * @fileoverview 历史/线上开机预测对比视图的纯格式化、筛选选项与图表几何函数。
 * 保持与后端 `ac_startup_prediction_query.py` 口径一致：偏差 = 预测 − 实际，
 * 0 分钟事件与等待事件（实际 > 0）分开展示，统一保留 1 位小数。
 */
import type {
  DtIntent,
  DtSelectOption,
  PredictionVersionRef,
  ShutdownEpisode,
  ShutdownPredictionPoint,
  StartupEpisode,
  StartupPredictionBackfill,
  StartupPredictionPoint,
  StartupPredictionSource,
} from '@dt/contracts'

import { formatDateTime } from '@/utils/datetime'

const SOURCE_LABELS: Record<StartupPredictionSource, string> = {
  recorded: '真实记录',
  backfilled: '历史补全',
}

const SOURCE_INTENTS: Record<StartupPredictionSource, DtIntent> = {
  recorded: 'info',
  backfilled: 'neutral',
}

/** 预测来源中文标签；缺失返回空串。 */
export function predictionSourceLabel(
  source: StartupPredictionSource | null | undefined,
): string {
  if (!source) return ''
  return SOURCE_LABELS[source]
}

/** 预测来源对应的标签语义色。 */
export function predictionSourceIntent(
  source: StartupPredictionSource | null | undefined,
): DtIntent {
  if (!source) return 'neutral'
  return SOURCE_INTENTS[source]
}

/** 预测时长 / MAE / RMSE 统一保留 1 位小数；0 显示为 `0.0 分钟`，缺测显示 `—`。 */
export function formatMinutesValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  return `${value.toFixed(1)} 分钟`
}

/** 有符号偏差（预测 − 实际），正数带 `+` 号；缺测显示 `—`。 */
export function formatSignedMinutes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  const prefix = value > 0 ? '+' : ''
  return `${prefix}${value.toFixed(1)} 分钟`
}

/** 模型版本标签：优先显示名称 + 版本号，缺失时退回短 UUID。 */
export function formatVersionLabel(ref: PredictionVersionRef): string {
  if (ref.name && ref.version !== null) {
    return `${ref.name} v${ref.version}`
  }
  if (ref.name) return ref.name
  return `版本 ${ref.model_version_id.slice(0, 8)}`
}

/** 补全任务是否仍在排队或执行中。 */
export function isBackfillActive(
  job: StartupPredictionBackfill | null,
): boolean {
  return job !== null && (job.status === 'queued' || job.status === 'running')
}

/** 补全任务进度百分比（0–100）。 */
export function backfillProgress(
  job: StartupPredictionBackfill | null,
): number {
  if (job === null || job.total_count <= 0) return 0
  return Math.min(
    100,
    Math.round((job.processed_count / job.total_count) * 100),
  )
}

/** 预测来源筛选器选项。 */
export function predictionSourceOptions(): DtSelectOption[] {
  return [
    { value: '', label: '全部来源' },
    { value: 'recorded', label: SOURCE_LABELS.recorded },
    { value: 'backfilled', label: SOURCE_LABELS.backfilled },
  ]
}

/** 模型版本筛选器选项，附带各自样本量。 */
export function versionFilterOptions(
  versions: readonly PredictionVersionRef[],
): DtSelectOption[] {
  return [
    { value: '', label: '全部模型版本' },
    ...versions.map((item) => ({
      value: item.model_version_id,
      label: `${formatVersionLabel(item)}（${item.count}）`,
    })),
  ]
}

/** 运行组合筛选器选项：汇总候选组合并去重排序。 */
export function runningSetFilterOptions(
  sets: readonly (readonly string[])[],
): DtSelectOption[] {
  const seen = new Map<string, string>()
  for (const group of sets) {
    const sorted = [...group].sort()
    if (sorted.length === 0) continue
    const key = sorted.join(',')
    if (!seen.has(key)) {
      seen.set(key, sorted.join('、'))
    }
  }
  const entries = [...seen.entries()].sort((left, right) =>
    left[1].localeCompare(right[1]),
  )
  return [
    { value: '', label: '全部组合' },
    ...entries.map(([value, label]) => ({ value, label })),
  ]
}

export interface ComparisonEpisodeRow {
  id: string
  started: string
  combination: string
  actual: string
  predicted: string
  error: string
  errorSigned: number | null
  sourceLabel: string
  sourceIntent: DtIntent
  versionLabel: string
  versionTitle: string
}

function resolveVersionDisplay(
  versionId: string | null | undefined,
  versionMap: ReadonlyMap<string, PredictionVersionRef>,
): { label: string; title: string } {
  if (!versionId) return { label: '—', title: '—' }
  const matched = versionMap.get(versionId)
  if (!matched) return { label: versionId.slice(0, 8), title: versionId }
  const label = formatVersionLabel(matched)
  return { label, title: `${label}（${matched.model_version_id}）` }
}

export type AnyPredictionEpisode = StartupEpisode | ShutdownEpisode
export type AnyPredictionPoint =
  StartupPredictionPoint | ShutdownPredictionPoint

function predictedOfPoint(point: AnyPredictionPoint): number {
  return 'predicted_loss_minutes' in point
    ? point.predicted_loss_minutes
    : point.predicted_duration_minutes
}

function toComparisonRow(
  item: AnyPredictionEpisode,
  versionMap: ReadonlyMap<string, PredictionVersionRef>,
): ComparisonEpisodeRow {
  const actual =
    'loss_minutes' in item ? item.loss_minutes : item.duration_minutes
  const predicted =
    'loss_minutes' in item
      ? (item.predicted_loss_minutes ?? null)
      : (item.predicted_duration_minutes ?? null)
  const diff = actual !== null && predicted !== null ? predicted - actual : null
  const version = resolveVersionDisplay(
    item.predicted_model_version_id,
    versionMap,
  )
  return {
    id: item.started_at,
    started: formatDateTime(item.started_at),
    combination:
      item.running_set.length > 0 ? item.running_set.join('、') : '（无）',
    actual: actual === null ? '—' : `${actual} 分钟`,
    predicted: formatMinutesValue(predicted),
    error: formatSignedMinutes(diff),
    errorSigned: diff,
    sourceLabel: predictionSourceLabel(item.prediction_source) || '—',
    sourceIntent: predictionSourceIntent(item.prediction_source),
    versionLabel: version.label,
    versionTitle: version.title,
  }
}

/** 把已预测的开关机事件转为对比明细表行。 */
export function toComparisonRows(
  episodes: readonly AnyPredictionEpisode[],
  versions: readonly PredictionVersionRef[],
): ComparisonEpisodeRow[] {
  const versionMap = new Map<string, PredictionVersionRef>()
  for (const item of versions) {
    versionMap.set(item.model_version_id, item)
  }
  return episodes.map((item) => toComparisonRow(item, versionMap))
}

export interface ChartDot {
  id: string
  x: number
  y: number
  isRecorded: boolean
  title: string
}

export interface ScatterGeometry {
  limit: number
  ticks: { value: number; position: number }[]
  dots: ChartDot[]
}

export interface ErrorTrendGeometry {
  minError: number
  maxError: number
  zeroY: number
  ticks: { value: number; y: number }[]
  dots: ChartDot[]
  polyline: string
}

export const CHART_WIDTH = 420
export const CHART_HEIGHT = 260
export const CHART_PAD_X = 44
export const CHART_PAD_Y = 26

/** 计算实际 vs 预测散点图的坐标与刻度。 */
export function buildScatterGeometry(
  points: readonly AnyPredictionPoint[],
): ScatterGeometry {
  const values = points.flatMap((point) => [
    point.actual_minutes,
    predictedOfPoint(point),
  ])
  const maxVal = values.length === 0 ? 20 : Math.max(...values)
  const limit = Math.max(20, Math.ceil(maxVal / 20) * 20)
  const plotW = CHART_WIDTH - CHART_PAD_X * 2
  const plotH = CHART_HEIGHT - CHART_PAD_Y * 2
  const mapX = (value: number): number => CHART_PAD_X + (value / limit) * plotW
  const mapY = (value: number): number =>
    CHART_HEIGHT - CHART_PAD_Y - (value / limit) * plotH
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const value = Math.round(limit * ratio)
    return { value, position: ratio }
  })
  const dots: ChartDot[] = points.map((point) => {
    const predicted = predictedOfPoint(point)
    const diff = predicted - point.actual_minutes
    const source = predictionSourceLabel(point.prediction_source)
    return {
      id: `${point.started_at}-${point.running_set.join(',')}`,
      x: mapX(point.actual_minutes),
      y: mapY(predicted),
      isRecorded: point.prediction_source === 'recorded',
      title:
        `${formatDateTime(point.started_at)} · ${point.running_set.join('、')}\n` +
        `实际 ${point.actual_minutes} 分钟 · 预测 ${predicted.toFixed(1)} 分钟` +
        `（偏差 ${formatSignedMinutes(diff)}，${source}）`,
    }
  })
  return { limit, ticks, dots }
}

/** 计算误差随时间趋势图的坐标、零误差基线与折线点串。 */
export function buildErrorTrendGeometry(
  points: readonly AnyPredictionPoint[],
): ErrorTrendGeometry {
  const errors = points.map(
    (point) => predictedOfPoint(point) - point.actual_minutes,
  )
  const maxAbs =
    errors.length === 0 ? 4 : Math.max(...errors.map((val) => Math.abs(val)))
  const step = maxAbs > 10 ? 10 : 2
  const absMax = Math.max(4, Math.ceil(maxAbs / step) * step)
  const minError = -absMax
  const maxError = absMax
  const plotW = CHART_WIDTH - CHART_PAD_X * 2
  const plotH = CHART_HEIGHT - CHART_PAD_Y * 2
  const mapY = (error: number): number =>
    CHART_HEIGHT -
    CHART_PAD_Y -
    ((error - minError) / (maxError - minError)) * plotH
  const zeroY = mapY(0)
  const count = points.length
  const dots: ChartDot[] = points.map((point, index) => {
    const predicted = predictedOfPoint(point)
    const diff = predicted - point.actual_minutes
    const ratio = count <= 1 ? 0.5 : index / (count - 1)
    const source = predictionSourceLabel(point.prediction_source)
    return {
      id: `${point.started_at}-${point.running_set.join(',')}`,
      x: CHART_PAD_X + ratio * plotW,
      y: mapY(diff),
      isRecorded: point.prediction_source === 'recorded',
      title:
        `${formatDateTime(point.started_at)} · ${point.running_set.join('、')}\n` +
        `偏差 ${formatSignedMinutes(diff)}（实际 ${point.actual_minutes} / 预测 ${predicted.toFixed(1)}，${source}）`,
    }
  })
  const ticks = [minError, minError / 2, 0, maxError / 2, maxError].map(
    (value) => ({ value: Math.round(value), y: mapY(value) }),
  )
  const polyline = dots
    .map((dot) => `${dot.x.toFixed(1)},${dot.y.toFixed(1)}`)
    .join(' ')
  return { minError, maxError, zeroY, ticks, dots, polyline }
}
