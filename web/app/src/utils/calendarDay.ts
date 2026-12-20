/** @fileoverview 按指定时区解析自然日边界的工具函数。 */

export const DEFAULT_CALENDAR_TIMEZONE = 'Asia/Shanghai' // 默认自然日计算时区

/**
 * 创建按指定时区输出日期的格式化器。
 * @param timezone 目标时区标识
 */
function dayFormatter(timezone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

/**
 * 判断采样时刻是否落在当前自然日内。
 * @param timestampMs 待判断的采样毫秒时间戳
 * @param nowMs 当前参考毫秒时间戳
 * @param timezone 目标时区标识
 */
export function isCurrentCalendarDay(
  timestampMs: number,
  nowMs: number,
  timezone = DEFAULT_CALENDAR_TIMEZONE,
): boolean {
  const formatter = dayFormatter(timezone)
  return (
    Number.isFinite(timestampMs) &&
    timestampMs <= nowMs &&
    formatter.format(timestampMs) === formatter.format(nowMs)
  )
}

/**
 * 计算当前自然日起始位置的毫秒时间戳。
 * @param nowMs 当前参考毫秒时间戳
 * @param timezone 目标时区标识
 */
export function calendarDayStart(
  nowMs: number,
  timezone = DEFAULT_CALENDAR_TIMEZONE,
): number {
  const formatter = dayFormatter(timezone)
  const day = formatter.format(nowMs)
  let left = nowMs - 36 * 3_600_000
  let right = nowMs
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (formatter.format(middle) === day) right = middle
    else left = middle + 1
  }
  return left
}
