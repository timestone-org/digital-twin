/** @fileoverview 开机事件页面的纯函数视图格式化、覆盖度排序与曲线时间窗计算。 */
import type {
  CombinationCoverage,
  SourceRange,
  DtIntent,
  DtSelectOption,
  StartupBatch,
  StartupEpisode,
  StartupPredictionSource,
} from '@dt/contracts'
import { STARTUP_OUTCOMES } from '@dt/contracts'

import {
  formatMinutesValue,
  formatSignedMinutes,
  predictionSourceLabel,
} from '@/features/hvac/startupPredictionComparison'
import { formatDateTime } from '@/utils/datetime'

// 开机事件结果的中文标签映射
const OUTCOME_LABELS: Record<string, string> = {
  usable: '可用',
  set_changed: '中途改了组合',
  timeout: '超时未达标',
  data_gap: '数据有缺口',
  unassessed: '未评估',
}

// 开机事件结果对应的标签语义映射
const OUTCOME_INTENTS: Record<string, DtIntent> = {
  usable: 'success',
  set_changed: 'warning',
  timeout: 'warning',
  data_gap: 'danger',
}

const TIMEOUT_MINUTES = 100 // 未达标事件的曲线默认展示时长（分钟）
const CURVE_PAD_MINUTES = 10 // 曲线起止前后预留缓冲分钟数
const MINUTE_MS = 60_000 // 单分钟对应的毫秒数

/**
 * 获取开机事件结果的中文标签，未知取值原样返回。
 * @param outcome 事件结果编码
 */
export function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? outcome
}

/**
 * 获取开机事件结果对应的展示语义。
 * @param outcome 事件结果编码
 */
export function outcomeIntent(outcome: string): DtIntent {
  return OUTCOME_INTENTS[outcome] ?? 'neutral'
}

/** 生成包含全部选项的事件结果筛选器选项列表。 */
export function outcomeOptions(): DtSelectOption[] {
  return [
    { value: '', label: '全部结果' },
    ...STARTUP_OUTCOMES.map((value) => ({ value, label: outcomeLabel(value) })),
  ]
}

/**
 * 将运行组合序号列表格式化为展示文本。
 * @param serials 参与运行的空调序号列表
 */
export function formatRunningSet(serials: readonly string[]): string {
  return serials.length === 0 ? '（无）' : serials.join('、')
}

/**
 * 将达标时长格式化为展示文案，空值显示占位符。
 * @param minutes 达标时长（分钟），未达标为 null
 */
export function formatDuration(minutes: number | null): string {
  return minutes === null ? '—' : `${minutes} 分钟`
}

/**
 * 按可用事件数降序排列组合覆盖度，数量相同时按组合名稳定排序。
 * @param items 组合覆盖度列表
 */
export function sortedCoverage(
  items: readonly CombinationCoverage[],
): CombinationCoverage[] {
  return [...items].sort((left, right) => {
    if (left.usable_count !== right.usable_count) {
      return right.usable_count - left.usable_count
    }
    return formatRunningSet(left.running_set).localeCompare(
      formatRunningSet(right.running_set),
    )
  })
}

export const THIN_THRESHOLD = 20 // 样本量偏少告警阈值
export const EPISODE_PAGE_SIZE = 20 // 单页展示的开机事件条数

/** 左栏组合覆盖度列表的行视图模型。 */
export interface CoverageRow {
  /** 运行组合筛选器使用的取值。 */
  value: string
  label: string
  count: number
  /** 当前列表内的最大事件数。 */
  max: number
  isThin: boolean
}

/**
 * 将组合覆盖度转换为左栏展示所需的行视图模型。
 * @param items 当前批次的组合覆盖度
 */
export function coverageRows(
  items: readonly CombinationCoverage[],
): CoverageRow[] {
  const rows = sortedCoverage(items)
  const max = Math.max(1, ...rows.map((item) => item.usable_count))
  return rows.map((item) => ({
    value: item.running_set.join(','),
    label: formatRunningSet(item.running_set),
    count: item.usable_count,
    max,
    isThin: item.usable_count < THIN_THRESHOLD,
  }))
}

/**
 * 生成包含全部选项的运行组合筛选器选项列表。
 * @param items 当前批次的组合覆盖度
 */
export function combinationOptions(
  items: readonly CombinationCoverage[],
): DtSelectOption[] {
  return [
    { value: '', label: '全部组合' },
    ...sortedCoverage(items).map((item) => ({
      value: item.running_set.join(','),
      label: `${formatRunningSet(item.running_set)}（${item.usable_count}）`,
    })),
  ]
}

/**
 * 计算单次开机事件下钻曲线的起止时间窗。
 * @param episode 目标开机事件
 */
export function curveWindow(episode: StartupEpisode): {
  from: string
  to: string
} {
  const started = Date.parse(episode.started_at)
  const ended =
    episode.complied_at === null
      ? started + TIMEOUT_MINUTES * MINUTE_MS
      : Date.parse(episode.complied_at)
  return {
    from: new Date(started - CURVE_PAD_MINUTES * MINUTE_MS).toISOString(),
    to: new Date(ended + CURVE_PAD_MINUTES * MINUTE_MS).toISOString(),
  }
}

/**
 * 计算抽取批次的分片完成百分比。
 * @param batch 当前抽取批次
 */
export function batchProgress(batch: StartupBatch): number {
  if (batch.shard_total <= 0) return 0
  return Math.round((batch.shard_done / batch.shard_total) * 100)
}

/**
 * 格式化抽取批次覆盖的时间窗文本。
 * @param batch 当前抽取批次
 */
export function formatWindow(batch: StartupBatch): string {
  return `${formatDateTime(batch.window_start)} — ${formatDateTime(batch.window_end)}`
}

const DAYS_PER_MONTH = 30.44 // 估算月度分片数使用的平均每月天数
const DAY_MS = 86_400_000 // 单日对应的毫秒数

/**
 * 校验自定义抽取时间区间是否合法，合法时返回 null。
 * @param range 当前选择的抽取区间
 */
export function rebuildRangeProblem(range: {
  from: string
  to: string
}): string | null {
  if (range.from !== '' && range.to !== '' && range.from >= range.to) {
    return '起始时间必须早于结束时间'
  }
  return null
}

/**
 * 判断抽取区间是否表示全部可用历史。
 * @param range 当前选择的抽取区间
 */
export function isFullHistory(range: { from: string; to: string }): boolean {
  return range.from === '' && range.to === ''
}

/**
 * 估算指定时间区间大约跨越的月度分片数。
 * @param range 抽取时间区间
 */
export function estimatedShards(range: { from: string; to: string }): number {
  const span = Date.parse(range.to) - Date.parse(range.from)
  if (!Number.isFinite(span) || span <= 0) return 0
  return Math.max(1, Math.ceil(span / DAY_MS / DAYS_PER_MONTH))
}

/**
 * 生成触发抽取前的确认提示文案。
 * @param range 用户选择的抽取区间
 * @param source 数据源实际可用时间范围
 */
export function describeRebuild(
  range: { from: string; to: string },
  source: SourceRange | null,
): string {
  const effective = {
    from: range.from || source?.start || '',
    to: range.to || source?.end || '',
  }
  const tail = '抽完之前，页面继续显示上一批次的结果。'
  if (effective.from === '' || effective.to === '') {
    return `将抽取全部可用历史。${tail}`
  }
  const span = `${formatDateTime(effective.from)} — ${formatDateTime(effective.to)}`
  const shards = estimatedShards(effective)
  return `将抽取 ${span}，约 ${shards} 个月度分片。${tail}`
}

/**
 * 格式化数据源可用历史范围的提示文案。
 * @param source 数据源可用时间范围
 */
export function describeSourceRange(source: SourceRange | null): string {
  if (source === null) return ''
  return `数据源现有 ${formatDateTime(source.start)} — ${formatDateTime(source.end)}`
}

/** 开机事件表格的行视图模型。 */
export interface EpisodeRow {
  id: string
  started: string
  combination: string
  duration: string
  predicted: string
  predictionSource: StartupPredictionSource | null
  predictionHint: string
  outcome: string
  intent: DtIntent
  isExcluded: boolean
  reason: string
  episode: StartupEpisode
}

/** 构造预测时长列的悬停详情：来源 + 有符号偏差（若存在实际达标时长）。 */
export function formatPredictionHint(episode: StartupEpisode): string {
  const predicted = episode.predicted_duration_minutes ?? null
  if (predicted === null) return '暂无预测记录'
  const parts: string[] = []
  const source = predictionSourceLabel(episode.prediction_source)
  if (source !== '') parts.push(source)
  if (episode.duration_minutes !== null) {
    parts.push(
      `偏差 ${formatSignedMinutes(predicted - episode.duration_minutes)}`,
    )
  }
  return parts.join(' · ')
}

/**
 * 将开机事件列表转换为表格展示所需的行视图模型。
 * @param episodes 当前页开机事件列表
 */
export function toEpisodeRows(
  episodes: readonly StartupEpisode[],
): EpisodeRow[] {
  return episodes.map((episode) => ({
    id: episode.started_at,
    started: formatDateTime(episode.started_at),
    combination: formatRunningSet(episode.running_set),
    duration: formatDuration(episode.duration_minutes),
    predicted: formatMinutesValue(episode.predicted_duration_minutes),
    predictionSource: episode.prediction_source ?? null,
    predictionHint: formatPredictionHint(episode),
    outcome: outcomeLabel(episode.outcome),
    intent: outcomeIntent(episode.outcome),
    isExcluded: episode.is_excluded,
    reason: episode.exclusion_reason ?? '',
    episode,
  }))
}
