/** @fileoverview 对话实时读数的显示格式化工具。 */
/**
 * 将实时读数格式化为适合界面展示的文本。
 * @param value 原始读数值
 * @param decimals 数值类型保留的小数位数
 */
export function formatLiveValue(value: unknown, decimals = 2): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value.toFixed(decimals) : '—'
  }
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'object') return JSON.stringify(value)
  return typeof value === 'string' ? value : '—'
}
