/** @fileoverview 大屏离线点位与台账列绑定工作簿、CSV 模板及其导入。 */
import { checkXlsxArchive, MAX_XLSX_FILE_BYTES } from '@/utils/checkXlsxArchive'
import type ExcelJS from 'exceljs'
import {
  MAX_BINDING_ROWS,
  parseBindingCsv,
  writeBindingCsv,
} from './offlineBindingCsv'
import type {
  OfflineBindingPoint,
  OfflineBindingRow,
  OfflineBindingSlot,
  OfflineDatasetColumn,
} from './offlineBindingTypes'

const BINDINGS = '待绑定'
const POINTS = '服务器点位'
const DATASET_COLUMNS_SHEET = '服务器台账列'
const DASHBOARD_ID = '大屏ID'
const VERSION = '大屏版本'
const NODE_ID = '节点ID'
const FIELD_KEY = '绑定槽'
const ENTITY_ID = '实体ID'
const TARGET_SOURCE = '目标数据源编码'
const TARGET_POINT = '目标点位编码'
const TARGET_DATASET = '目标台账编码'
const TARGET_COLUMN = '目标列标识'
const ENTITY_PREFIX = 'id:'
const REQUIRED_COLUMNS = [
  DASHBOARD_ID,
  VERSION,
  NODE_ID,
  FIELD_KEY,
  ENTITY_ID,
  TARGET_SOURCE,
  TARGET_POINT,
] as const
const TARGET_COLUMNS = [
  [TARGET_SOURCE, 22],
  [TARGET_POINT, 28],
  [TARGET_DATASET, 22],
  [TARGET_COLUMN, 28],
] as const
const BINDING_COLUMNS = [
  [DASHBOARD_ID, 39],
  [VERSION, 12],
  [NODE_ID, 39],
  [FIELD_KEY, 34],
  [ENTITY_ID, 28],
  ['节点名称', 24],
  ['绑定槽名称', 28],
  ['绑定来源', 14],
  ['数据类型', 12],
  ['当前点位或台账列身份', 54],
  ...TARGET_COLUMNS,
] as const
const DATASET_COLUMNS = [
  ['台账编码', 22],
  ['台账名称', 24],
  ['列标识', 26],
  ['列名称', 28],
  ['数据类型', 13],
  ['单位', 12],
  ['列来源', 14],
  ['服务器台账列身份', 40],
] as const
const SOURCE_NAMES = {
  opcua: '实时',
  archive: '历史',
  dataset: '台账最新值',
}
const DATASET_SOURCE_NAMES = {
  manual: '人工录入',
  point: '点位聚合',
  formula: '公式',
}
const POINT_COLUMNS = [
  ['数据源编码', 21],
  ['数据源名称', 25],
  ['点位编码', 27],
  ['点位名称', 26],
  ['点位说明', 36],
  ['数据类型', 13],
  ['单位', 12],
  ['记录历史', 13],
  ['服务器点位身份', 57],
] as const
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAX_COLUMNS = 32

type BindingColumn =
  | (typeof REQUIRED_COLUMNS)[number]
  | typeof TARGET_DATASET
  | typeof TARGET_COLUMN
type ReadCell = (column: BindingColumn) => string
type Column = readonly [label: string, width: number]

interface BindingTemplate {
  dashboardId: string
  dashboardVersion: number
  slots: readonly OfflineBindingSlot[]
}

interface BindingWorkbook extends BindingTemplate {
  points?: readonly OfflineBindingPoint[]
  datasetColumns?: readonly OfflineDatasetColumn[]
}

function bindingValues(input: BindingTemplate) {
  if (input.slots.length > MAX_BINDING_ROWS) throw new Error('绑定表行数过多')
  return input.slots.map((slot) => [
    input.dashboardId,
    input.dashboardVersion,
    slot.nodeId,
    slot.fieldKey,
    // 防止 Excel 打开 CSV 时把纯数字或日期样式的实体 ID 改写。
    slot.entityId === '' ? '' : `${ENTITY_PREFIX}${slot.entityId}`,
    slot.nodeLabel,
    slot.slotLabel,
    SOURCE_NAMES[slot.sourceKind],
    slot.dataType,
    slot.currentDatasetKey ?? slot.currentNodeKey ?? '',
    '',
    '',
    '',
    '',
  ])
}

export function exportOfflineBindingCsv(input: BindingTemplate): string {
  const text = writeBindingCsv([
    BINDING_COLUMNS.map(([label]) => label),
    ...bindingValues(input),
  ])
  if (new TextEncoder().encode(text).byteLength > MAX_XLSX_FILE_BYTES)
    throw new Error('CSV 绑定模板不能超过 5 MB')
  return text
}

function addSheet(
  book: ExcelJS.Workbook,
  name: string,
  columns: readonly Column[],
) {
  const sheet = book.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
  })
  sheet.columns = columns.map(([header, width]) => ({
    header,
    width,
    style: { numFmt: '@' },
  }))
  sheet.getRow(1).height = 28
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF24475E' },
    }
    cell.alignment = { vertical: 'middle' }
  })
  return sheet
}

function addBindings(book: ExcelJS.Workbook, input: BindingTemplate): void {
  const sheet = addSheet(book, BINDINGS, BINDING_COLUMNS)
  const firstTargetColumn = BINDING_COLUMNS.length - TARGET_COLUMNS.length + 1
  for (const values of bindingValues(input)) {
    const row = sheet.addRow(values)
    row.getCell(2).numFmt = '0'
    for (
      let column = firstTargetColumn;
      column <= BINDING_COLUMNS.length;
      column += 1
    ) {
      row.getCell(column).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFF0C2' },
      }
    }
  }
  sheet.autoFilter = {
    from: 'A1',
    to: { row: sheet.rowCount, column: BINDING_COLUMNS.length },
  }
}

function addPoints(
  book: ExcelJS.Workbook,
  points: readonly OfflineBindingPoint[],
): void {
  const sheet = addSheet(book, POINTS, POINT_COLUMNS)
  for (const point of points) {
    sheet.addRow([
      point.sourceCode,
      point.sourceName,
      point.pointCode,
      point.name,
      point.description ?? '',
      point.dataType,
      point.unit ?? '',
      point.archiveEnabled ? '是' : '否',
      point.nodeKey,
    ])
  }
  sheet.autoFilter = {
    from: 'A1',
    to: { row: sheet.rowCount, column: POINT_COLUMNS.length },
  }
}

function addDatasets(
  book: ExcelJS.Workbook,
  columns: readonly OfflineDatasetColumn[],
): void {
  const sheet = addSheet(book, DATASET_COLUMNS_SHEET, DATASET_COLUMNS)
  for (const column of columns) {
    sheet.addRow([
      column.tableCode,
      column.tableName,
      column.columnKey,
      column.name,
      column.dataType,
      column.unit ?? '',
      DATASET_SOURCE_NAMES[column.source],
      column.datasetKey,
    ])
  }
  sheet.autoFilter = {
    from: 'A1',
    to: { row: sheet.rowCount, column: DATASET_COLUMNS.length },
  }
}

export async function exportOfflineBindingWorkbook(
  input: BindingWorkbook,
): Promise<Blob> {
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  addBindings(book, input)
  if (input.points !== undefined) addPoints(book, input.points)
  if (input.datasetColumns !== undefined)
    addDatasets(book, input.datasetColumns)
  const bytes = new Uint8Array(await book.xlsx.writeBuffer())
  try {
    await checkXlsxArchive(bytes.buffer)
  } catch {
    throw new Error('工作簿超出可导入大小，可改为导出 CSV 绑定模板')
  }
  return new Blob([bytes], { type: XLSX_MIME })
}

function findColumns(headers: readonly string[]) {
  const columns = new Map<string, number>()
  for (const [index, title] of headers.entries()) {
    if (title === '') continue
    if (columns.has(title)) throw new Error(`绑定表表头「${title}」重复`)
    columns.set(title, index)
  }
  const missing = REQUIRED_COLUMNS.filter((title) => !columns.has(title))
  if (missing.length > 0) throw new Error(`绑定表缺少列：${missing.join('、')}`)
  if (columns.has(TARGET_DATASET) !== columns.has(TARGET_COLUMN))
    throw new Error(
      `台账绑定表头须同时包含「${TARGET_DATASET}」和「${TARGET_COLUMN}」`,
    )
  return (title: BindingColumn) => columns.get(title)
}

function readTargets(get: ReadCell) {
  const targetDatasetCode = get(TARGET_DATASET).trim()
  const targetColumnKey = get(TARGET_COLUMN).trim()
  return {
    targetSourceCode: get(TARGET_SOURCE).trim(),
    targetPointCode: get(TARGET_POINT).trim(),
    ...(targetDatasetCode === '' && targetColumnKey === ''
      ? {}
      : { targetDatasetCode, targetColumnKey }),
  }
}

function readRow(get: ReadCell, rowNumber: number): OfflineBindingRow | null {
  const targets = readTargets(get)
  if (Object.values(targets).every((value) => value === '')) return null
  const dashboardId = get(DASHBOARD_ID).trim()
  const rawVersion = get(VERSION).trim()
  const dashboardVersion = Number(rawVersion)
  const nodeId = get(NODE_ID).trim()
  const fieldKey = get(FIELD_KEY).trim()
  const entityId = get(ENTITY_ID)
  if (!dashboardId || !nodeId || !fieldKey)
    throw new Error(`第 ${rowNumber} 行缺少大屏ID、节点ID或绑定槽`)
  if (!/^[1-9]\d*$/.test(rawVersion) || !Number.isSafeInteger(dashboardVersion))
    throw new Error(`第 ${rowNumber} 行的大屏版本无效`)
  return {
    dashboardId,
    dashboardVersion,
    nodeId,
    fieldKey,
    entityId: entityId.startsWith(ENTITY_PREFIX)
      ? entityId.slice(ENTITY_PREFIX.length)
      : entityId,
    ...targets,
    rowNumber,
  }
}

function xlsxText(cell: ExcelJS.Cell, title: string): string {
  const { value } = cell
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (title === VERSION && typeof value === 'number') return String(value)
  throw new Error(
    `第 ${cell.row} 行「${title}」请填写文本。编码和列标识中的前导零应完整保留。`,
  )
}

async function loadBindingSheet(
  buffer: ArrayBuffer,
): Promise<ExcelJS.Worksheet> {
  await checkXlsxArchive(buffer)
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  try {
    await book.xlsx.load(buffer)
  } catch {
    throw new Error('Excel 文件读取失败，请使用导出的绑定模板')
  }
  const sheet = book.getWorksheet(BINDINGS)
  if (!sheet) throw new Error(`缺少「${BINDINGS}」工作表`)
  if (sheet.rowCount > MAX_BINDING_ROWS + 1) throw new Error('绑定表行数过多')
  if (sheet.getRow(1).cellCount > MAX_COLUMNS) throw new Error('绑定表列数过多')
  return sheet
}

async function readWorkbook(buffer: ArrayBuffer): Promise<OfflineBindingRow[]> {
  const sheet = await loadBindingSheet(buffer)
  const head = sheet.getRow(1)
  const headers = Array.from({ length: head.cellCount }, (_, index) =>
    xlsxText(head.getCell(index + 1), '表头').trim(),
  )
  const column = findColumns(headers)
  const result: OfflineBindingRow[] = []
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const entry = readRow((title) => {
      const index = column(title)
      return index === undefined ? '' : xlsxText(row.getCell(index + 1), title)
    }, rowNumber)
    if (entry !== null) result.push(entry)
  }
  return result
}

function decodeCsv(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    throw new Error('CSV 文件编码无效，请另存为 CSV UTF-8')
  }
}

function readCsv(buffer: ArrayBuffer): OfflineBindingRow[] {
  const [head, ...rows] = parseBindingCsv(decodeCsv(buffer))
  if (!head) throw new Error('CSV 文件是空的')
  const column = findColumns(head.cells.map((cell) => cell.trim()))
  const result: OfflineBindingRow[] = []
  for (const row of rows) {
    if (row.cells.length > head.cells.length)
      throw new Error(`第 ${row.rowNumber} 行的列数多于表头`)
    const entry = readRow((title) => {
      const index = column(title)
      return index === undefined ? '' : (row.cells[index] ?? '')
    }, row.rowNumber)
    if (entry !== null) result.push(entry)
  }
  return result
}

export async function readOfflineBindingFile(
  file: File,
): Promise<OfflineBindingRow[]> {
  const name = file.name.toLowerCase()
  if (!name.endsWith('.xlsx') && !name.endsWith('.csv'))
    throw new Error('请选择 .xlsx 或 CSV UTF-8 绑定表')
  if (file.size > MAX_XLSX_FILE_BYTES) throw new Error('绑定表不能超过 5 MB')
  const buffer = await file.arrayBuffer()
  return name.endsWith('.xlsx') ? readWorkbook(buffer) : readCsv(buffer)
}
