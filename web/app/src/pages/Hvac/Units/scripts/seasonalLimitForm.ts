/** @fileoverview 两季达标范围的草稿构建、年度日期校验与提交载荷组装。 */
import type { AcCompliancePolicyInput } from '@dt/contracts'

import { toLimitPayload, validateRows } from './acLimitForm'
import type { LimitRow } from './acLimitForm'

/** 冬季达标范围配置草稿。 */
export interface WinterDraft {
  isEnabled: boolean
  start: string
  end: string
  rows: LimitRow[]
}

/** 创建默认未启用的冬季达标范围草稿。 */
export function emptyWinter(): WinterDraft {
  return { isEnabled: false, start: '', end: '', rows: [] }
}

/**
 * 校验字符串是否为合法的 MM-DD 年度日期。
 * @param value 待校验的日期字符串
 */
export function validMonthDay(value: string): boolean {
  if (!/^\d{2}-\d{2}$/.test(value)) return false
  const month = Number(value.slice(0, 2))
  const day = Number(value.slice(3, 5))
  const date = new Date(Date.UTC(2000, month - 1, day))
  return date.getUTCMonth() + 1 === month && date.getUTCDate() === day
}

/**
 * 检查核心温湿度指标的上下限是否均已填写。
 * @param rows 待检查的达标范围行
 */
function complete(rows: readonly LimitRow[]): boolean {
  return ['workshop_temp_avg', 'workshop_humidity_avg'].every((metric) => {
    const row = rows.find((item) => item.metric === metric)
    return (
      row !== undefined && row.lower.trim() !== '' && row.upper.trim() !== ''
    )
  })
}

/**
 * 校验非冬季与冬季达标范围及冬季时间配置，返回错误文案或 null。
 * @param rows 非冬季达标范围行
 * @param winter 冬季配置草稿
 */
export function validateSeasonalLimits(
  rows: readonly LimitRow[],
  winter: WinterDraft,
): string | null {
  const invalid = validateRows(rows)
  if (invalid !== null || !winter.isEnabled) return invalid
  if (!validMonthDay(winter.start) || !validMonthDay(winter.end)) {
    return '请填写有效的冬季开始和结束日期，格式为 MM-DD'
  }
  if (!complete(rows) || !complete(winter.rows)) {
    return '配置冬季时间后，冬季和非冬季的温湿度上下限都必须填写'
  }
  return validateRows(winter.rows)
}

/**
 * 将两季达标范围表单状态组装为策略提交载荷。
 * @param rows 非冬季达标范围行
 * @param winter 冬季配置草稿
 */
export function seasonalPayload(
  rows: readonly LimitRow[],
  winter: WinterDraft,
): AcCompliancePolicyInput {
  return {
    non_winter: toLimitPayload(rows),
    winter_period: winter.isEnabled
      ? { start: winter.start, end: winter.end }
      : null,
    winter: winter.isEnabled ? toLimitPayload(winter.rows) : [],
  }
}
