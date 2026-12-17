/**
 * @fileoverview 报告表格列宽权重与拥挤度计算，算法与服务端 `table_layout.py` 逐项一致，
 * 保证编辑器占位骨架、正文试算表格与 Word 成品列宽比例完全对齐。
 */

const MIN_COL_RATIO = 0.08
const MAX_COL_RATIO = 0.45
const WIDE_TABLE_COLS = 7
const ULTRA_WIDE_TABLE_COLS = 10
const SAMPLE_LIMIT = 120
const ASCII_MAX = 127
const NARROW_ASCII = new Set(['i', 'l', 'I', '1', '.', ',', ':', ';', '|', '!'])

/**
 * 估算文本视觉宽度（全角/中文计 2，窄 ASCII 计 0.65，其余 ASCII 计 1）。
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
 * 将正权重数组归一化并施加最小/最大列宽保护。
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
 * 按表头与前 120 行数据的 P90 视觉宽度计算列宽比例（和为 1）。
 * @param headers 表头文案列表
 * @param rows 表格数据行
 * @param colCount 显式列数（缺省取表头长度）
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
    // 与服务端 table_layout.py 同口径：表头留 1.15 余量，数据宽上限 42
    rawWeights.push(Math.max(4, headerWidth * 1.15, Math.min(p90, 42)))
  }
  return normalizeRatios(rawWeights)
}

/**
 * 按列数返回与 Word 一致的紧凑字号档位。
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
