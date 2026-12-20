/**
 * @fileoverview 报告表格列宽比例估算、紧凑样式档位与窄布局判定。
 */

const MIN_COL_RATIO = 0.08 // 单列最小宽度比例
const MAX_COL_RATIO = 0.45 // 单列最大宽度比例
const WIDE_TABLE_COLS = 7 // 紧凑字号档位触发列数
const ULTRA_WIDE_TABLE_COLS = 10 // 超紧凑字号档位触发列数
const SAMPLE_LIMIT = 120 // 列宽估算采样行数上限
const ASCII_MAX = 127 // ASCII 字符码上限
const NARROW_ASCII = new Set(['i', 'l', 'I', '1', '.', ',', ':', ';', '|', '!']) // 窄宽度 ASCII 字符集合

/**
 * 估算文本的显示宽度权重。
 * @param text 待估算文本
 */
export function visualWidth(text: string): number {
  let total = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code > ASCII_MAX) total += 2
    else if (NARROW_ASCII.has(char)) total += 0.65
    else total += 1
  }
  return total
}

/**
 * 将正权重数组归一化并限制在最小与最大列宽比例内。
 * @param weights 原始权重列表
 */
export function normalizeRatios(weights: readonly number[]): number[] {
  const count = weights.length
  if (count === 0) return []
  if (count === 1) return [1]
  const cleaned = weights.map((value) =>
    Number.isFinite(value) ? Math.max(0.01, value) : 1,
  )
  const total = cleaned.reduce((sum, item) => sum + item, 0)
  const ratios = cleaned.map((item) => item / total)
  const minBound = Math.min(MIN_COL_RATIO, 0.7 / count)
  const maxBound = Math.max(MAX_COL_RATIO, 1.5 / count)
  const clamped = ratios.map((item) =>
    Math.min(maxBound, Math.max(minBound, item)),
  )
  const clampedTotal = clamped.reduce((sum, item) => sum + item, 0)
  return clamped.map((item) => item / clampedTotal)
}

/**
 * 根据表头与数据内容计算各列宽度比例。
 * @param headers 表头文案列表
 * @param rows 表格数据行
 * @param colCount 显式列数
 */
export function computeColumnWeights(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  colCount?: number,
): number[] {
  const count = colCount ?? headers.length
  if (count <= 0) return []
  if (count === 1) return [1]
  const sampled = rows.slice(0, SAMPLE_LIMIT)
  const rawWeights: number[] = []
  for (let col = 0; col < count; col += 1) {
    const header = headers[col]
    const headerWidth = header !== undefined ? visualWidth(header) : 4
    const widths: number[] = []
    for (const row of sampled) {
      const cell = row[col]
      if (cell) widths.push(visualWidth(cell))
    }
    widths.sort((left, right) => left - right)
    const p90 =
      widths.length > 0
        ? (widths[
            Math.min(widths.length - 1, Math.floor(widths.length * 0.9))
          ] ?? headerWidth)
        : headerWidth
    rawWeights.push(Math.max(4, headerWidth * 1.15, Math.min(p90, 42)))
  }
  return normalizeRatios(rawWeights)
}

/**
 * 按列数返回表格紧凑样式档位。
 * @param colCount 表格列数
 */
export function tableDensityClass(
  colCount: number,
): '' | 'is-compact' | 'is-ultra-compact' {
  if (colCount >= ULTRA_WIDE_TABLE_COLS) return 'is-ultra-compact'
  if (colCount >= WIDE_TABLE_COLS) return 'is-compact'
  return ''
}

/**
 * 判断当前纸张与列数下是否容易出现单列过窄折行。
 * @param colCount 表格列数
 * @param orientation 纸张方向
 * @param size 纸张规格
 */
export function isNarrowTableLayout(
  colCount: number,
  orientation: 'portrait' | 'landscape' = 'portrait',
  size = 'A4',
): boolean {
  const isWidePaper = orientation === 'landscape' || size === 'A3'
  return colCount > (isWidePaper ? 10 : 6)
}
