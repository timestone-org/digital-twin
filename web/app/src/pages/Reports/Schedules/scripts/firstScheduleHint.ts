/** @fileoverview 计算定时规则首次调度将生成的最近完整报告期提示文案。 */
import type { ReportTemplateSummary } from '@dt/contracts'
import { validateScheduleFields } from './scheduleForm'

/** 报告周期粒度类型。 */
type Grain = ReportTemplateSummary['granularity']
/**
 * 计算参考日期对应的上一完整报告期标识。
 * @param grain 报告周期粒度
 * @param year 参考年份
 * @param month 参考月份
 * @param day 参考日期
 */
function previous(
  grain: Grain,
  year: number,
  month: number,
  day: number,
): string {
  if (grain === 'year') return String(year - 1)
  if (grain === 'quarter')
    return month <= 3
      ? year - 1 + 'Q4'
      : year + 'Q' + Math.floor((month - 1) / 3)
  const date = new Date(
    Date.UTC(year, month - 1, grain === 'day' ? day - 1 : 0),
  )
  return date.toISOString().slice(0, grain === 'day' ? 10 : 7)
}

/**
 * 根据周期、延迟与时区生成首次调度目标报告期提示文案。
 * @param grain 报告周期粒度
 * @param delay 期末延迟小时数文本
 * @param timezone 业务时区标识
 * @param now 参考时间戳（毫秒）
 */
export function firstScheduleHint(
  grain: Grain,
  delay: string,
  timezone: string,
  now = Date.now(),
): string {
  const hours = validateScheduleFields('preview', delay).fields?.delay_hours
  if (hours === undefined) return ''
  if (!timezone) return '暂时无法确定业务时区。'
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(now - hours * 3600000)
  /**
   * 读取格式化日期部件中的指定数值字段。
   * @param key 日期部件键名
   */
  const read = (key: string) => Number(local.find((p) => p.type === key)?.value)
  const period = previous(grain, read('year'), read('month'), read('day'))
  return (
    '按 ' +
    timezone +
    ' 计算，若现在启用，首次调度将生成 ' +
    period +
    ' 期报告。具体时间由调度服务决定。'
  )
}
