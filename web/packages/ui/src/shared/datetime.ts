/** @fileoverview UTC RFC3339 与本地分钟表示之间的时刻换算与格式化工具。 */

const LOCAL_MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/ // 本地分钟输入格式规则

/**
 * 将数值格式化为左侧补零的固定宽度字符串。
 * @param value 待格式化数值
 * @param width 目标字符串宽度
 */
function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

/**
 * 取一个时刻的**本地**年月日时分，拼成 `YYYY-MM-DDTHH:mm`。
 * @param at 时刻
 */
export function localMinuteOf(at: Date): string {
  const day = `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  return `${day}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * UTC RFC3339 → 本地时的 `YYYY-MM-DDTHH:mm`；给不出取值时返回空串。
 * @param iso UTC RFC3339 时刻，空串表示没有取值
 */
export function toLocalMinuteInput(iso: string): string {
  if (iso === '') return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return localMinuteOf(at)
}

/**
 * 本地时的 `YYYY-MM-DDTHH:mm` → UTC RFC3339；形状不对时返回空串。
 * @param local 原生 datetime-local 控件的取值
 */
export function fromLocalMinuteInput(local: string): string {
  if (!LOCAL_MINUTE.test(local)) return ''
  const at = new Date(local)
  if (Number.isNaN(at.getTime())) return ''
  return at.toISOString()
}

/**
 * 毫秒时间戳 → 本地时的 `YYYY-MM-DD HH:mm`，给图表轴与 tooltip 用。
 * @param epochMs 毫秒时间戳
 */
export function formatLocalMinute(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return ''
  return localMinuteOf(new Date(epochMs)).replace('T', ' ')
}
