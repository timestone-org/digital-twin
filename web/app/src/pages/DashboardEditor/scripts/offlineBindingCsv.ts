/** @fileoverview 离线点位绑定表的 UTF-8 CSV 编解码。 */
export const MAX_BINDING_ROWS = 20_000 // 允许的最大数据行数
const MAX_CSV_COLUMNS = 32 // 允许的最大列数
const CELL = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n|$)/gy // 单个 CSV 单元格匹配规则
const CSV_FORMULA_LEAD = /^(?:[\t\r\n]|\s*[=+@-])/ // 需转义的公式前导字符模式

/** 解析出的单行 CSV 数据及原始行号。 */
interface CsvRow {
  cells: string[]
  rowNumber: number
}

/**
 * 去掉单元格外层引号并还原内部转义引号。
 * @param cell 原始单元格文本
 */
function unquote(cell: string): string {
  return cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell
}

/**
 * 提取单个匹配片段的单元格文本、分隔符及换行数。
 * @param match 单个单元格匹配片段
 */
function readCell([, raw = '', separator = '']: RegExpExecArray) {
  const cell = unquote(raw)
  return { cell, separator, breaks: cell.match(/\r\n|\r|\n/g)?.length ?? 0 }
}

/**
 * 将 UTF-8 CSV 文本解析为带原始行号的数据行列表。
 * @param text CSV 文本内容
 */
export function parseBindingCsv(text: string): CsvRow[] {
  const body = text.replace(/^\uFEFF/, '')
  const rows: CsvRow[] = []
  let cells: string[] = []
  let line = 1
  let rowNumber = line
  let offset = 0
  for (const match of body.matchAll(CELL)) {
    if (match[0] === '' && cells.length === 0) break
    const { cell, separator, breaks } = readCell(match)
    cells.push(cell)
    if (cells.length > MAX_CSV_COLUMNS) throw new Error('CSV 列数过多')
    line += breaks
    offset += match[0].length
    if (separator === ',') continue
    rows.push({ cells, rowNumber })
    if (rows.length > MAX_BINDING_ROWS + 1) throw new Error('绑定表行数过多')
    cells = []
    line++
    rowNumber = line
  }
  if (offset !== body.length) throw new Error(`CSV 第 ${line} 行格式错误`)
  return rows
}

/**
 * 对单个单元格进行公式防护与 CSV 引号转义。
 * @param cell 单元格值
 */
function quote(cell: string | number): string {
  const raw = String(cell)
  const text = CSV_FORMULA_LEAD.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/**
 * 将二维行数据编码为带 BOM 的 UTF-8 CSV 文本。
 * @param rows 待导出的二维数据行
 */
export function writeBindingCsv(
  rows: readonly (readonly (string | number)[])[],
) {
  return `\uFEFF${rows.map((row) => row.map(quote).join(',')).join('\r\n')}\r\n`
}
