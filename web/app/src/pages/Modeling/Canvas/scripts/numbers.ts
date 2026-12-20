/** @fileoverview 统一格式化结果视图中的数值、百分比与评估指标。 */

const DIGITS = 4 // 小数显示的有效数字位数
const TINY = 1e-4 // 切换为科学计数法的绝对值阈值

/**
 * 去除小数文本的末尾零并保留指数部分。
 *
 * @param text 待修剪的数字文本
 */
function trimmed(text: string): string {
  const [mantissa = '', exponent] = text.split('e')
  const lean = mantissa.includes('.')
    ? mantissa.replace(/0+$/, '').replace(/\.$/, '')
    : mantissa
  return exponent === undefined ? lean : `${lean}e${exponent}`
}

/**
 * 格式化常规数值，无效值返回占位符。
 *
 * @param value 待格式化的数值
 */
export function niceNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  if (Number.isInteger(value)) return String(value)
  const size = Math.abs(value)
  if (size < TINY) return trimmed(value.toExponential(DIGITS - 1))
  return trimmed(size < 1 ? value.toPrecision(DIGITS) : value.toFixed(DIGITS))
}

const PERCENT_FLOOR = 0.01 // 百分数极小值显示下限

/**
 * 避免未达百分之百的数值因舍入显示为 100%。
 *
 * @param value 原始百分数值
 * @param text 格式化后的百分数文本
 */
function capped(value: number, text: string): string {
  const shown = Number(text)
  if (Math.abs(value) >= 100 || Math.abs(shown) < 100) return text
  return value > 0 ? '99.9' : '-99.9'
}

/**
 * 将百分数值格式化为带百分号的展示文本。
 *
 * @param value 已换算为百分数的数值
 */
export function percentText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  if (value === 0) return '0%'
  const size = Math.abs(value)
  if (size < PERCENT_FLOOR) {
    return `${value > 0 ? '<' : '>-'}${PERCENT_FLOOR}%`
  }
  return `${capped(value, trimmed(value.toFixed(size < 1 ? 2 : 1)))}%`
}

/**
 * 为数值添加千分位分隔符。
 *
 * @param value 待格式化的数值
 */
export function grouped(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

// 统一保留三位小数的回归指标键集合。
const REGRESSION_KEYS = new Set([
  'r2',
  'mae',
  'rmse',
  'mape',
  'max_error',
  'residual_mean',
  'residual_std',
  'residual_p05',
  'residual_p95',
  'residual_max_abs',
])

/**
 * 按指标键名对应的精度规则格式化评估指标值。
 *
 * @param key 指标键名
 * @param value 指标数值
 */
export function metricNumber(
  key: string,
  value: number | null | undefined,
): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (key === 'mse') return value.toFixed(2)
  return REGRESSION_KEYS.has(key) ? value.toFixed(3) : niceNumber(value)
}
