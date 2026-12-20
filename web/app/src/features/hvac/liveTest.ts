/** @fileoverview 实时读数到模型推荐入参的转换，以及读数陈旧度与提示判定。 */
import type {
  AcModel,
  AcUnitLiveReading,
  AcUnitReadingValues,
  DtIntent,
  ModelPredictReadings,
  ModelRecommendResult,
  RoomLiveReadings,
} from '@dt/contracts'

import { formatSet } from './modelView'

export const LIVE_STALE_MINUTES = 5 // 读数判定为陈旧的分钟阈值

// 逐机读数的固定键序
export const LIVE_READING_KEYS = [
  'workshop_temp_avg',
  'workshop_humidity_avg',
  'fresh_air_temp',
  'fresh_air_humidity',
  'chilled_water_supply_temp',
  'ac_temp_setpoint',
  'ac_humidity_setpoint',
  'supply_air_temp',
  'supply_air_humidity',
  'return_air_temp',
  'return_air_humidity',
  'mixed_air_temp',
  'mixed_air_humidity',
  'chilled_water_supply_pressure',
  'heat_steam_temp',
  'heat_steam_pressure',
  'humidify_steam_temp',
  'humidify_steam_pressure',
  'fan_frequency',
  'outdoor_temp',
  'outdoor_humidity',
] as const satisfies readonly (keyof AcUnitReadingValues)[]

/** 一台的读数草稿：预填实时值，清空 = 缺测。 */
export type ReadingDraft = Record<string, AcUnitReadingValues>

/**
 * 单台机组的实时读数转换为推荐入参，缺测字段直接省略。
 * @param values 单台机组的读数映射
 */
export function toPredictReadings(
  values: AcUnitReadingValues,
): ModelPredictReadings {
  const out: ModelPredictReadings = {}
  for (const key of LIVE_READING_KEYS) {
    const value = values[key]
    if (value != null) out[key] = value
  }
  return out
}

/**
 * 判断读数对象是否至少包含一个有效测点。
 * @param values 单台机组的读数映射
 */
export function hasAnyReading(values: AcUnitReadingValues): boolean {
  return LIVE_READING_KEYS.some((key) => values[key] != null)
}

/**
 * 判断机组是否具备可用于自动推荐或下发的房间温湿度实测。
 * @param unit 单台机组的实时读数
 */
export function hasRoomCondition(unit: AcUnitLiveReading): boolean {
  return (
    unit.sampled_at !== null &&
    (unit.readings.workshop_temp_avg !== null ||
      unit.readings.workshop_humidity_avg !== null)
  )
}

/**
 * 将读数草稿字典转换为推荐入参字典，忽略没有任何有效测点的机组。
 * @param draft 逐台的读数草稿
 */
export function toRecommendReadings(
  draft: Readonly<ReadingDraft>,
): Record<string, ModelPredictReadings> {
  const out: Record<string, ModelPredictReadings> = {}
  for (const [serial, values] of Object.entries(draft)) {
    if (hasAnyReading(values)) out[serial] = toPredictReadings(values)
  }
  return out
}

/**
 * 判断采样间隔是否落在上一分钟内。
 * @param age 采样距今毫秒数
 */
function inPreviousMinute(age: number) {
  return age > 0 && age <= 60_000
}

/**
 * 提取与原始读数不同的手动覆盖字段。
 * @param reading 当前预测读数
 * @param original 原始实时读数
 */
function manualOverrides(
  reading: ModelPredictReadings,
  original: AcUnitReadingValues,
) {
  const overrides: ModelPredictReadings = {}
  for (const key of LIVE_READING_KEYS) {
    const value = reading[key]
    if (value != null && value !== original[key]) overrides[key] = value
  }
  return overrides
}

/**
 * 为仍使用实测值的机组保留采样时间。
 * @param readings 推荐入参字典
 * @param draft 当前读数草稿
 * @param units 实时读数列表
 * @param at 服务端取数时刻
 */
export function withSampleTimes(
  readings: Record<string, ModelPredictReadings>,
  draft: ReadingDraft,
  units: readonly AcUnitLiveReading[],
  at: string | null | undefined,
): Record<string, ModelPredictReadings> {
  const timed = { ...readings }
  for (const unit of units) {
    const reading = readings[unit.serial]
    if (!reading || !unit.sampled_at) continue
    if (!isDraftEdited(draft, [unit])) {
      timed[unit.serial] = {
        ...reading,
        sampled_at: unit.sampled_at,
        ...(unit.raw_values ? { raw_values: { ...unit.raw_values } } : {}),
        ...(unit.raw_sampled_at ? { raw_sampled_at: unit.raw_sampled_at } : {}),
      }
      continue
    }
    const age = Date.parse(at ?? '') - Date.parse(unit.sampled_at)
    if (inPreviousMinute(age)) continue
    const overrides = manualOverrides(reading, unit.readings)
    if (Object.keys(overrides).length) timed[unit.serial] = overrides
    else delete timed[unit.serial]
  }
  return timed
}

/**
 * 从实时读数列表构建可编辑草稿。
 * @param units 实时读数列表
 */
export function draftFromUnits(
  units: readonly AcUnitLiveReading[],
): ReadingDraft {
  const draft: ReadingDraft = {}
  for (const unit of units) draft[unit.serial] = { ...unit.readings }
  return draft
}

/**
 * 判断草稿是否相对实时读数发生过手动调整。
 * @param draft 当前草稿
 * @param units 实时读数列表
 */
export function isDraftEdited(
  draft: Readonly<ReadingDraft>,
  units: readonly AcUnitLiveReading[],
): boolean {
  return units.some((unit) => {
    const edited = draft[unit.serial]
    if (edited === undefined) return false
    return LIVE_READING_KEYS.some((key) => edited[key] !== unit.readings[key])
  })
}

/**
 * 计算取数时刻与采样时刻之间的分钟差。
 * @param asOf 服务端取数时刻
 * @param sampledAt 机组最后采样时刻
 */
export function stalenessMinutes(
  asOf: string,
  sampledAt: string | null,
): number | null {
  if (sampledAt === null) return null
  const end = Date.parse(asOf)
  const start = Date.parse(sampledAt)
  if (Number.isNaN(end) || Number.isNaN(start)) return null
  return Math.max(0, (end - start) / 60000)
}

/**
 * 判断机组读数是否超过陈旧阈值。
 * @param asOf 服务端取数时刻
 * @param sampledAt 机组最后采样时刻
 */
export function isStaleReading(
  asOf: string,
  sampledAt: string | null,
): boolean {
  const minutes = stalenessMinutes(asOf, sampledAt)
  return minutes !== null && minutes > LIVE_STALE_MINUTES
}

/**
 * 统计读数陈旧的机组数量及最长陈旧分钟数。
 * @param readings 房间实时读数
 */
export function staleStats(readings: RoomLiveReadings | null): {
  count: number
  minutes: number
} {
  if (readings === null) return { count: 0, minutes: 0 }
  const overdue = readings.units
    .map((unit) => stalenessMinutes(readings.as_of, unit.sampled_at))
    .filter(
      (minutes): minutes is number =>
        minutes !== null && minutes > LIVE_STALE_MINUTES,
    )
  return { count: overdue.length, minutes: Math.max(0, ...overdue) }
}

/**
 * 找出模型服务组合中未出现在推荐结果里的组合键。
 * @param found 当前模型
 * @param result 本次推荐结果
 */
export function missingSetKeys(
  found: AcModel | null,
  result: ModelRecommendResult | null,
): string[] {
  if (found === null || result === null) return []
  const answered = new Set(result.items.map((item) => item.set_key))
  return found.serving_sets.map(formatSet).filter((key) => !answered.has(key))
}

/** 顶部提示区要说的一件事。 */
export interface LiveNotice {
  id: string
  intent: DtIntent
  text: string
}

/** 判定这些提示要不要出现所需的全部事实。 */
export interface LiveNoticeInput {
  /** 模型此刻正在排队或训练，但带着上一次的工件。 */
  isRetraining: boolean
  /** 上一次重训失败了，用的是更早那一次成功训练的工件。 */
  isLastTrainingFailed: boolean
  /** 弹窗开着的时候这个模型重训完了。 */
  isModelRetrained: boolean
  resultEdited: boolean
  resultBlind: boolean
  staleCount: number
  staleMinutes: number
  missingCount: number
  allMissing: boolean
}

/** 单条状态提示规则。 */
interface NoticeRule {
  id: string
  intent: DtIntent
  when: (input: LiveNoticeInput) => boolean
  text: (input: LiveNoticeInput) => string
}

// 顶部提示区规则表，按展示顺序排列
const NOTICE_RULES: readonly NoticeRule[] = [
  {
    id: 'retraining',
    intent: 'info',
    when: (input) => input.isRetraining,
    text: () =>
      '模型正在重训；这次用的是上一次训练的工件，与页面上的评估同源。',
  },
  {
    id: 'last-failed',
    intent: 'warning',
    when: (input) => input.isLastTrainingFailed,
    text: () => '最近一次重新训练失败，当前使用此前成功训练的模型版本。',
  },
  {
    id: 'retrained',
    intent: 'info',
    when: (input) => input.isModelRetrained,
    text: () => '模型已完成重训，点「重新取数并推荐」用新工件重算。',
  },
  {
    id: 'edited',
    intent: 'warning',
    when: (input) => input.resultEdited,
    text: () => '结果基于手动调整过的读数，不是当前实时工况。',
  },
  {
    id: 'blind',
    intent: 'warning',
    when: (input) => input.resultBlind,
    text: () =>
      '这次没有任何实时读数，结果只反映时段、季节与组合本身，不含当前温湿度。',
  },
  {
    id: 'stale',
    intent: 'warning',
    when: (input) => input.staleCount > 0,
    text: (input) =>
      `有 ${input.staleCount} 台的最新读数已经是 ${input.staleMinutes} 分钟前的了，结果可能反映不了当下。`,
  },
  {
    id: 'missing',
    intent: 'info',
    when: (input) => input.missingCount > 0 && !input.allMissing,
    text: (input) =>
      `${input.missingCount} 台机组窗内没有读数，它们的条件按未知处理。`,
  },
]

/**
 * 该出现的提示，按固定次序。
 * @param input 判定所需的事实
 */
export function liveTestNotices(input: LiveNoticeInput): LiveNotice[] {
  return NOTICE_RULES.filter((rule) => rule.when(input)).map((rule) => ({
    id: rule.id,
    intent: rule.intent,
    text: rule.text(input),
  }))
}
