/** @fileoverview 按报告粒度和业务时区生成与步进报告期。 */
import type { ReportTemplate } from '@dt/contracts'

/** 日历时间分量类型。 */
type CalendarPart = 'year' | 'month' | 'day'

/**
 * 提取指定的日历时间分量值。
 * @param parts 格式化后的时间分量列表
 * @param type 目标分量类型
 */
function part(parts: Intl.DateTimeFormatPart[], type: CalendarPart): string {
  const value = parts.find((item) => item.type === type)?.value
  if (value === undefined) throw new RangeError(`报告期缺少 ${type}`)
  return value
}

/**
 * 格式化业务时区下的当前报告期。
 * @param granularity 报告粒度
 * @param timezone IANA 业务时区
 * @param at 参照时刻
 */
export function currentReportPeriod(
  granularity: ReportTemplate['granularity'],
  timezone: string,
  at: Date,
): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at)
  const year = part(parts, 'year')
  const month = part(parts, 'month')
  if (granularity === 'year') return year
  if (granularity === 'quarter')
    return `${year}Q${Math.floor((Number(month) - 1) / 3) + 1}`
  if (granularity === 'month') return `${year}-${month}`
  return `${year}-${month}-${part(parts, 'day')}`
}

/**
 * 将数字补齐为至少两位的字符串。
 * @param value 待格式化的数字
 */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 将报告期向前或向后移动一个周期；格式无法识别时返回原值。
 * @param period 当前报告期字符串
 * @param granularity 报告粒度
 * @param delta 偏移量（-1 上一期，1 下一期）
 */
export function stepReportPeriod(
  period: string,
  granularity: ReportTemplate['granularity'],
  delta: -1 | 1,
): string {
  const text = period.trim()
  if (granularity === 'year') {
    const match = /^(\d{4})$/.exec(text)
    if (!match) return period
    const next = Math.max(1970, Math.min(2999, Number(match[1]) + delta))
    return String(next)
  }
  if (granularity === 'quarter') {
    const match = /^(\d{4})Q([1-4])$/.exec(text)
    if (!match) return period
    const total = Number(match[1]) * 4 + (Number(match[2]) - 1) + delta
    const year = Math.floor(total / 4)
    const quarter = (((total % 4) + 4) % 4) + 1
    return `${year}Q${quarter}`
  }
  if (granularity === 'month') {
    const match = /^(\d{4})-(\d{2})$/.exec(text)
    if (!match) return period
    const total = Number(match[1]) * 12 + (Number(match[2]) - 1) + delta
    const year = Math.floor(total / 12)
    const month = (((total % 12) + 12) % 12) + 1
    return `${year}-${pad2(month)}`
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return period
  const utc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]) + delta,
  )
  const d = new Date(utc)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
