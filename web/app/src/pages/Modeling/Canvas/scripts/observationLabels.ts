/** @fileoverview 观察图 9 个 SVG 单位字号的标签预算与可读数值简记。 */
import { niceNumber } from './numbers'

function glyphWidth(char: string): number {
  if (/^[ .,:;|'il!]$/u.test(char)) return 3.5
  if (/^[0-9a-z+-]$/u.test(char) && char !== 'm' && char !== 'w') return 6
  if (/^[A-Z]$/u.test(char) && char !== 'M' && char !== 'W') return 7.5
  return 10
}

function widthOf(value: string): number {
  let width = 0
  for (const char of value) width += glyphWidth(char)
  return width
}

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
/** 缩写中间部分，给字段前缀和点位后缀分别保留空间。 */
export function fitLabel(value: string, width: number): string {
  if (widthOf(value) <= width) return value
  const budget = Math.max(0, width - glyphWidth('…'))
  const chars = Array.from(value)
  const suffix = prefix([...chars].reverse(), budget * 0.43)
    .reverse()
    .join('')
  return prefix(chars, budget - widthOf(suffix)).join('') + '…' + suffix
}

/** 超宽数字使用科学计数法，保留完整指数。 */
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
