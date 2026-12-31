/** @fileoverview 空调模型列表与评估视图的状态文案、指标格式化、排序及行映射工具。 */
import type {
  AcModel,
  AcModelPredictionMode,
  AcModelStatus,
  DtIntent,
  DtTableSort,
  ModelErrorStats,
  ModelMetricsBlock,
  ModelPrediction,
  ModelReliability,
} from '@dt/contracts'

import { formatMonthDay, formatDateTime, formatSince } from '@/utils/datetime'

export const R2_WEAK = 0.3 // 决定系数弱相关阈值
export const COVERAGE_LOW = 0.7 // 区间覆盖率偏低阈值

// 决定系数指标说明文案
export const R2_HELP =
  '决定系数为 1 表示预测与实际完全一致，为 0 表示与均值基准表现相同，负值表示低于该基准。' +
  '统计全部折外预测，包括实际达标时长为 0 的开机。实际时长都相同或旧评估缺少该指标时显示「—」。'

// 均方误差指标说明文案
export const MSE_HELP =
  '全部折外预测的 P50 与实际时长之差的平方均值，包括实际时长为 0 的开机。单位是分钟²，越小越好。'

// 判零率与判出率指标说明文案
export const HIT_RATE_HELP =
  '判零率表示实际时长为零的样本中预测为零的比例。判出率表示实际时长大于零的样本中预测为非零的比例。' +
  '判出率越低，漏判等待需求的情况越多。'

// 预测模式选项列表
export const PREDICTION_MODES = [
  { value: 'startup', label: '仅开机' },
  { value: 'shutdown', label: '仅关机' },
  { value: 'both', label: '开机和关机' },
] as const satisfies readonly { value: AcModelPredictionMode; label: string }[]

/**
 * 获取预测模式对应的展示文案。
 * @param mode 预测模式
 */
export function predictionModeLabel(
  mode: AcModelPredictionMode | undefined,
): string {
  return (
    PREDICTION_MODES.find((item) => item.value === (mode ?? 'both'))?.label ??
    ''
  )
}

/**
 * 判断预测模式是否包含开机预测。
 * @param mode 预测模式
 */
export function hasStartup(mode: AcModelPredictionMode | undefined): boolean {
  return mode !== 'shutdown'
}

/**
 * 判断预测模式是否包含关机预测。
 * @param mode 预测模式
 */
export function hasShutdown(mode: AcModelPredictionMode | undefined): boolean {
  return mode !== 'startup'
}

// 模型状态展示配置
export const MODEL_STATUS_VIEW: Record<
  AcModelStatus,
  { label: string; intent: DtIntent }
> = {
  not_requested: { label: '无需开机训练', intent: 'neutral' },
  queued: { label: '排队中', intent: 'info' },
  training: { label: '训练中', intent: 'info' },
  ready: { label: '就绪', intent: 'success' },
  failed: { label: '失败', intent: 'danger' },
}

// 模型可靠性等级展示配置
export const RELIABILITY_VIEW: Record<
  ModelReliability,
  { label: string; intent: DtIntent }
> = {
  reliable: { label: '可靠', intent: 'success' },
  indicative: { label: '参考', intent: 'warning' },
  weak: { label: '仅供参考', intent: 'danger' },
}

/**
 * 将机组序列号数组格式化为升序拼接的组合键。
 * @param serials 机组序列号列表
 */
export function formatSet(serials: readonly string[]): string {
  return [...serials].sort().join('+')
}

/**
 * 将分钟数格式化为带单位的字符串，缺失或无效值返回占位符。
 * @param value 分钟数值
 */
export function formatMinutes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  return `${value.toFixed(1)} 分钟`
}

/**
 * 根据评估指标块计算均方误差。
 * @param block 模型评估指标块
 */
export function meanSquaredError(
  block: ModelMetricsBlock | null,
): number | null {
  return block === null ? null : block.rmse ** 2
}

/**
 * 将均方误差格式化为带单位的字符串，缺失或无效值返回占位符。
 * @param value 均方误差数值
 */
export function formatMse(value: number | null): string {
  return value !== null && Number.isFinite(value)
    ? `${value.toFixed(2)} 分钟²`
    : '—'
}

/**
 * 将覆盖率格式化为整数百分比字符串。
 * @param value 覆盖率比例值
 */
export function formatCoverage(value: number): string {
  return `${Math.round(value * 100)}%`
}

/**
 * 将比例值格式化为整数百分比字符串，缺失或无效值返回占位符。
 * @param value 比例数值
 */
export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  return `${Math.round(value * 100)}%`
}

/**
 * 将决定系数格式化为两位小数字符串，缺失或无效值返回占位符。
 * @param value 决定系数数值
 */
export function formatR2(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  return value.toFixed(2)
}

/**
 * 根据决定系数取值返回对应的文本语义色类名。
 * @param value 决定系数数值
 */
export function r2Class(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'text-text-disabled'
  }
  if (value < 0) return 'text-state-danger'
  if (value < R2_WEAK) return 'text-state-warning'
  return 'text-text-primary'
}

/**
 * 计算单条折外预测的有符号误差（预测值减实际值）。
 * @param row 折外预测记录
 */
export function signedError(row: ModelPrediction): number {
  return row.p50 - row.actual_minutes
}

/**
 * 判断实际值是否落在折外预测的 P10–P90 区间内。
 * @param row 折外预测记录
 */
export function isCovered(row: ModelPrediction): boolean {
  return row.p10 <= row.actual_minutes && row.actual_minutes <= row.p90
}

/**
 * 判断模型当前是否处于排队或训练状态。
 * @param model 模型信息
 */
export function isModelBusy(model: AcModel): boolean {
  return model.status === 'queued' || model.status === 'training'
}

/** 模型列表表格行展示数据。 */
export interface ModelRow {
  evaluationSource: string
  id: string
  name: string
  notice: string | null
  description: string | null
  status: AcModelStatus
  statusLabel: string
  statusIntent: DtIntent
  sets: string
  setsTitle: string
  sample: string
  sampleSplit: string | null
  r2: string
  r2Class: string
  mse: string
  mae: string
  coverage: string | null
  isCoverageLow: boolean
  trained: string
  trainedTitle: string
  window: string | null
  sortValues: Record<ModelSortKey, number | null>
  model: AcModel
}

// 支持排序的模型列表列键名
export const MODEL_SORT_KEYS = [
  'sample',
  'r2',
  'mse',
  'mae',
  'training',
] as const

/** 支持排序的模型列表列键类型。 */
export type ModelSortKey = (typeof MODEL_SORT_KEYS)[number]

/**
 * 将模型列表映射为表格行展示数据。
 * @param models 模型列表
 * @param now 计算相对时间的参照时刻
 */
export function toModelRows(
  models: readonly AcModel[],
  now: Date = new Date(),
): ModelRow[] {
  return models.map((model) => toModelRow(model, now))
}

/**
 * 将单个模型映射为表格行展示数据。
 * @param model 模型信息
 * @param now 计算相对时间的参照时刻
 */
function toModelRow(model: AcModel, now: Date): ModelRow {
  const status = MODEL_STATUS_VIEW[model.status]
  const overall = model.metrics?.overall ?? null
  const graded = overall?.hot ?? overall
  const r2 = overall?.r2 ?? null
  const mse = meanSquaredError(overall)
  return {
    id: model.id,
    name: model.name,
    evaluationSource: hasStartup(model.prediction_mode) ? '内置折外评估' : '',
    notice: noticeOf(model),
    description: model.description,
    status: model.status,
    statusLabel: status.label,
    statusIntent: status.intent,
    ...setsOf(model.serving_sets),
    ...sampleCells(model.sample_count, overall),
    r2: formatR2(r2),
    r2Class: r2Class(r2),
    mse: formatMse(mse),
    ...gradeCells(graded),
    ...trainingCells(model, now),
    sortValues: {
      sample: model.sample_count,
      r2,
      mse,
      mae: graded?.mae ?? null,
      training: trainedAtMs(model.trained_at),
    },
    model,
  }
}

/**
 * 生成样本总数与非零/零拆分展示文案。
 * @param total 样本总数
 * @param overall 总体评估指标块
 */
function sampleCells(total: number | null, overall: ModelMetricsBlock | null) {
  const split =
    overall === null || overall.zero_count === null
      ? null
      : `非零 ${overall.hot?.count ?? 0} · 零 ${overall.zero_count}`
  return {
    sample: total === null ? '—' : String(total),
    sampleSplit: split,
  }
}

/**
 * 生成误差与覆盖率相关展示单元格数据。
 * @param graded 误差统计指标
 */
function gradeCells(graded: ModelErrorStats | null) {
  return {
    mae: graded === null ? '—' : formatMinutes(graded.mae),
    coverage: graded === null ? null : formatCoverage(graded.coverage),
    isCoverageLow: graded !== null && graded.coverage < COVERAGE_LOW,
  }
}

/**
 * 生成模型训练时间与数据窗口展示字段。
 * @param model 模型信息
 * @param now 计算相对时间的参照时刻
 */
function trainingCells(model: AcModel, now: Date) {
  const at = model.trained_at
  return {
    trained: at === null ? '未训练' : formatSince(at, now),
    trainedTitle: formatDateTime(at, '未训练'),
    window: windowOf(model),
  }
}

/**
 * 将训练时刻字符串解析为毫秒时间戳。
 * @param at ISO 时间字符串或空值
 */
function trainedAtMs(at: string | null): number | null {
  return at === null ? null : Date.parse(at)
}

/**
 * 格式化服务组合摘要文案及完整悬浮标题。
 * @param sets 服务组合序列号二维数组
 */
function setsOf(sets: readonly (readonly string[])[]): {
  sets: string
  setsTitle: string
} {
  const keys = sets.map(formatSet)
  const shown = keys.slice(0, 2).join(' · ')
  const rest = keys.length - 2
  return {
    sets: rest > 0 ? `${shown} +${rest}` : shown,
    setsTitle: keys.join('\n'),
  }
}

/**
 * 格式化模型训练数据时间窗口文案。
 * @param model 模型信息
 */
function windowOf(model: AcModel): string | null {
  if (model.window_start === null || model.window_end === null) return null
  return `${formatMonthDay(model.window_start)} → ${formatMonthDay(model.window_end)}`
}

/**
 * 提取模型行优先展示的状态提示文案。
 * @param model 模型信息
 */
function noticeOf(model: AcModel): string | null {
  if (model.status === 'failed' && model.error !== null) return model.error
  if (model.is_batch_stale) return '数据已更新，可重训'
  if (model.is_feature_stale) return '特征口径已更新，建议重训'
  return null
}

/**
 * 对模型表格行执行客户端排序，空值固定排在末尾。
 * @param rows 模型表格行列表
 * @param sort 当前排序状态，空值按创建时间倒序
 */
export function sortModelRows(
  rows: readonly ModelRow[],
  sort: DtTableSort | null,
): ModelRow[] {
  const copy = [...rows]
  if (sort === null || !isModelSortKey(sort.key)) {
    return copy.sort((left, right) =>
      right.model.created_at.localeCompare(left.model.created_at),
    )
  }
  const key = sort.key
  return copy.sort((left, right) =>
    compareNullLast(left.sortValues[key], right.sortValues[key], sort.desc),
  )
}

/**
 * 判断键名是否为受支持的模型排序列。
 * @param key 待校验键名
 */
function isModelSortKey(key: string): key is ModelSortKey {
  return (MODEL_SORT_KEYS as readonly string[]).includes(key)
}

/**
 * 比较两个可空数值，将空值固定置于末尾。
 * @param left 左侧数值
 * @param right 右侧数值
 * @param desc 是否降序排列
 */
function compareNullLast(
  left: number | null,
  right: number | null,
  desc: boolean,
): number {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  return desc ? right - left : left - right
}

/** 按服务组合分组的模型评估表格行。 */
export interface SetMetricsRow {
  id: string
  set: string
  count: string
  r2: string
  r2Class: string
  mse: string
  mae: string
  coverage: string
  width: string
  zeroHit: string
  hotHit: string
  reliabilityLabel: string
  reliabilityIntent: DtIntent
  hasSamples: boolean
}

/**
 * 将按组合分组的评估指标映射为表格行列表。
 * @param bySet 以组合键为索引的评估指标映射
 */
export function toSetRows(
  bySet: Record<string, ModelMetricsBlock | null>,
): SetMetricsRow[] {
  return Object.entries(bySet).map(([key, block]) =>
    block === null ? emptySetRow(key) : filledSetRow(key, block),
  )
}

/**
 * 构造无样本组合的占位评估行。
 * @param key 服务组合键名
 */
function emptySetRow(key: string): SetMetricsRow {
  return {
    id: key,
    set: key,
    count: '0',
    r2: '—',
    mse: '—',
    r2Class: 'text-text-disabled',
    mae: '—',
    coverage: '—',
    width: '—',
    zeroHit: '—',
    hotHit: '—',
    reliabilityLabel: '无样本',
    reliabilityIntent: 'neutral',
    hasSamples: false,
  }
}

/**
 * 构造包含样本评估数据的组合评估行。
 * @param key 服务组合键名
 * @param block 组合评估指标块
 */
function filledSetRow(key: string, block: ModelMetricsBlock): SetMetricsRow {
  const graded = block.hot ?? block
  const reliability = RELIABILITY_VIEW[graded.reliability]
  return {
    id: key,
    set: key,
    count:
      block.zero_count === null
        ? String(block.count)
        : `非零 ${block.hot?.count ?? 0} / 零 ${block.zero_count}`,
    r2: formatR2(block.r2),
    r2Class: r2Class(block.r2),
    mse: formatMse(meanSquaredError(block)),
    mae: formatMinutes(graded.mae),
    coverage: formatCoverage(graded.coverage),
    width: formatMinutes(graded.mean_width),
    zeroHit: formatRate(block.zero_hit_rate),
    hotHit: formatRate(block.hot_hit_rate),
    reliabilityLabel: reliability.label,
    reliabilityIntent: reliability.intent,
    hasSamples: true,
  }
}
