/** @fileoverview 观察图 9 个 SVG 单位字号的标签预算与可读数值简记。 */
import { niceNumber } from './numbers'

/**
 * 估算单个字符在图表标签字号下的显示宽度。
 *
 * @param char 待估算的单个字符
 */
function glyphWidth(char: string): number {
  if (/^[ .,:;|'il!]$/u.test(char)) return 3.5
  if (/^[0-9a-z+-]$/u.test(char) && char !== 'm' && char !== 'w') return 6
  if (/^[A-Z]$/u.test(char) && char !== 'M' && char !== 'W') return 7.5
  return 10
}

/**
 * 估算整段文本在图表标签字号下的显示宽度。
 *
 * @param value 待估算的文本
 */
function widthOf(value: string): number {
  let width = 0
  for (const char of value) width += glyphWidth(char)
  return width
}

/**
 * 按可用宽度截取字符序列的前缀。
 *
 * @param chars 待截取的字符数组
 * @param available 允许占用的最大宽度
 */
function prefix(chars: readonly string[], available: number): string[] {
  const kept: string[] = []
  let used = 0
  for (const char of chars) {
    used += glyphWidth(char)
    if (used > available) break
    kept.push(char)
  }
  return kept
}
/**
 * 按可用宽度省略文本中间部分以保留首尾信息。
 *
 * @param value 原始标签文本
 * @param width 允许占用的最大宽度
 */
export function fitLabel(value: string, width: number): string {
  if (widthOf(value) <= width) return value
  const budget = Math.max(0, width - glyphWidth('…'))
  const chars = Array.from(value)
  const suffix = prefix([...chars].reverse(), budget * 0.43)
    .reverse()
    .join('')
  return prefix(chars, budget - widthOf(suffix)).join('') + '…' + suffix
}

/**
 * 将坐标轴数值格式化为适合指定宽度的文本。
 *
 * @param value 待格式化的数值
 * @param width 允许占用的最大宽度
 */
export function axisNumber(value: number, width: number): string {
  const normal = niceNumber(value)
  if (widthOf(normal) <= width) return normal
  for (const precision of [2, 1, 0]) {
    const [mantissa = '', exponent = '0'] = value
      .toExponential(precision)
      .split('e')
    const notation = String(Number(mantissa)) + 'e' + Number(exponent)
    if (widthOf(notation) <= width || precision === 0) return notation
  }
  return normal
}
