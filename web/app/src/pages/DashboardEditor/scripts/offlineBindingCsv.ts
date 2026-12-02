/** @fileoverview 离线点位绑定表的 UTF-8 CSV 编解码。 */
export const MAX_BINDING_ROWS = 20_000
const MAX_CSV_COLUMNS = 32
const CELL = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n|$)/gy
const CSV_FORMULA_LEAD = /^(?:[\t\r\n]|\s*[=+@-])/

interface CsvRow {
  cells: string[]
  rowNumber: number
}

function unquote(cell: string): string {
  return cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell
}

function readCell([, raw = '', separator = '']: RegExpExecArray) {
  const cell = unquote(raw)
  return { cell, separator, breaks: cell.match(/\r\n|\r|\n/g)?.length ?? 0 }
}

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

function quote(cell: string | number): string {
  const raw = String(cell)
  const text = CSV_FORMULA_LEAD.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function writeBindingCsv(
  rows: readonly (readonly (string | number)[])[],
) {
  return `\uFEFF${rows.map((row) => row.map(quote).join(',')).join('\r\n')}\r\n`
}
