/**
 * @fileoverview 关机事件页签的纯呈现规则：结局文案、表格行映射与曲线时间窗。
 */
import type {
  DtIntent,
  DtSegmentedOption,
  DtSelectOption,
  ShutdownEpisode,
  StartupPredictionSource,
} from '@dt/contracts'
import { SHUTDOWN_OUTCOMES } from '@dt/contracts'

import {
  formatMinutesValue,
  formatSignedMinutes,
  predictionSourceLabel,
} from '@/features/hvac/startupPredictionComparison'
import { formatDateTime } from '@/utils/datetime'
import { formatDuration, formatRunningSet } from './startupView'

export type EventKind = 'startup' | 'shutdown'

export const EVENT_KIND_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'startup', label: '开机事件' },
  { value: 'shutdown', label: '关机事件' },
]

const SHUTDOWN_OUTCOME_LABELS: Record<string, string> = {
  usable: '可用（已失标）',
  pre_noncompliant: '停前未达标',
  restarted: '未失标即复开',
  timeout: '超时未失标',
  data_gap: '数据有缺口',
  unassessed: '未评估',
}

const SHUTDOWN_OUTCOME_INTENTS: Record<string, DtIntent> = {
  usable: 'success',
  pre_noncompliant: 'warning',
  restarted: 'neutral',
  timeout: 'warning',
  data_gap: 'danger',
  unassessed: 'neutral',
}

const DEFAULT_FALLBACK_MINUTES = 60
const MAX_CURVE_SPAN_MINUTES = 180
const CURVE_PAD_MINUTES = 10
const MINUTE_MS = 60_000

/** 关机结果的中文标签；未知值原样透出。 */
export function shutdownOutcomeLabel(outcome: string): string {
  return SHUTDOWN_OUTCOME_LABELS[outcome] ?? outcome
}

/** 关机结果的语义色。 */
export function shutdownOutcomeIntent(outcome: string): DtIntent {
  return SHUTDOWN_OUTCOME_INTENTS[outcome] ?? 'neutral'
}

/** 关机结果筛选器的选项，含「全部」。 */
export function shutdownOutcomeOptions(): DtSelectOption[] {
  return [
    { value: '', label: '全部结果' },
    ...SHUTDOWN_OUTCOMES.map((value) => ({
      value,
      label: shutdownOutcomeLabel(value),
    })),
  ]
}

/** 关机下钻曲线取哪一段：全停前 10 分钟至首次失标（或维持段末）后 10 分钟。 */
export function shutdownCurveWindow(episode: ShutdownEpisode): {
  from: string
  to: string
} {
  const started = Date.parse(episode.started_at)
  const rawEnd =
    episode.lost_at !== null
      ? Date.parse(episode.lost_at)
      : started +
        Math.max(episode.hold_minutes ?? DEFAULT_FALLBACK_MINUTES, 30) *
          MINUTE_MS
  const clampedEnd = Math.min(
    rawEnd,
    started + MAX_CURVE_SPAN_MINUTES * MINUTE_MS,
  )
  return {
    from: new Date(started - CURVE_PAD_MINUTES * MINUTE_MS).toISOString(),
    to: new Date(clampedEnd + CURVE_PAD_MINUTES * MINUTE_MS).toISOString(),
  }
}

export interface ShutdownEpisodeRow {
  id: string
  started: string
  combination: string
  lossDuration: string
  holdDuration: string
  predicted: string
  predictionSource: StartupPredictionSource | null
  predictionHint: string
  outcome: string
  intent: DtIntent
  isExcluded: boolean
  reason: string
  episode: ShutdownEpisode
}

/** 构造关机预测时长列的悬停详情：来源 + 有符号偏差。 */
export function formatShutdownPredictionHint(episode: ShutdownEpisode): string {
  const predicted = episode.predicted_loss_minutes ?? null
  if (predicted === null) return '暂无预测记录'
  const parts: string[] = []
  const source = predictionSourceLabel(episode.prediction_source)
  if (source !== '') parts.push(source)
  if (episode.loss_minutes !== null) {
    parts.push(`偏差 ${formatSignedMinutes(predicted - episode.loss_minutes)}`)
  }
  return parts.join(' · ')
}

/** 把关机事件数组映射为表格行。 */
export function toShutdownEpisodeRows(
  episodes: readonly ShutdownEpisode[],
): ShutdownEpisodeRow[] {
  return episodes.map((episode) => ({
    id: episode.started_at,
    started: formatDateTime(episode.started_at),
    combination: formatRunningSet(episode.running_set),
    lossDuration: formatDuration(episode.loss_minutes),
    holdDuration: formatDuration(episode.hold_minutes),
    predicted: formatMinutesValue(episode.predicted_loss_minutes),
    predictionSource: episode.prediction_source ?? null,
    predictionHint: formatShutdownPredictionHint(episode),
    outcome: shutdownOutcomeLabel(episode.outcome),
    intent: shutdownOutcomeIntent(episode.outcome),
    isExcluded: episode.is_excluded,
    reason: episode.exclusion_reason ?? '',
    episode,
  }))
}
