/** @fileoverview 将字节数格式化为易读体积文本的工具函数。 */

const UNITS = ['B', 'KB', 'MB', 'GB'] as const // 文件体积单位列表
const STEP = 1024 // 相邻单位进位基数
const FRACTION_BELOW = 10 // 保留一位小数的数值阈值

/**
 * 将字节数格式化为带单位的体积字符串。
 * @param bytes 待格式化的字节数
 */
export function formatSize(bytes: number): string {
  let value = Math.max(0, bytes)
  let unit = 0
  while (value >= STEP && unit < UNITS.length - 1) {
    value /= STEP
    unit += 1
  }
  const shown =
    value < FRACTION_BELOW && unit > 0
      ? Math.round(value * 10) / 10
      : Math.round(value)
  return `${shown} ${UNITS[unit]}`
}
