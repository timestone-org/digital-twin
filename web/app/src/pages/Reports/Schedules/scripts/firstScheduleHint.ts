/** @fileoverview 定时规则首次调度的最近完整报告期，与服务端 due_period 对齐。 */
import type { ReportTemplateSummary } from '@dt/contracts'
import { validateScheduleFields } from './scheduleForm'

type Grain = ReportTemplateSummary['granularity']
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

/** 不虚构执行时刻，首次调度补最近已经到期的一期。
 * @param grain 周期
 * @param delay 期末延迟小时数
 * @param timezone 服务业务时区
 * @param now 当前时间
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
