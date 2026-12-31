/** @fileoverview 点位 CSV 导入导出、模板生成、表格矩阵解析与行级错误汇总。 */
import type {
  CollectDataType,
  CollectPoint,
  CollectPointImportItemInput,
  CollectPointUpdateInput,
  CollectProtocol,
} from '@dt/contracts'
import {
  COLLECT_DATA_TYPES,
  COLLECT_MIN_ARCHIVE_HEARTBEAT_MS,
  COLLECT_MIN_INTERVAL_MS,
} from '@dt/contracts'
import { pointCodeProblem } from './pointCode'

const BOM = '\uFEFF' // UTF-8 字节序标记

// 导入导出统一列定义与模板列顺序
export const CSV_COLUMNS = [
  { key: 'code', label: '点位编码', required: true },
  { key: 'name', label: '名称', required: false },
  { key: 'description', label: '描述', required: false },
  { key: 'address', label: '寻址串', required: false },
  { key: 'data_type', label: '数据类型', required: false },
  { key: 'unit', label: '单位', required: false },
  { key: 'sampling_interval_ms', label: '采样周期(ms)', required: false },
  { key: 'deadband', label: '归档死区', required: false },
  { key: 'archive_enabled', label: '归档', required: false },
  { key: 'archive_max_interval_ms', label: '归档心跳(ms)', required: false },
  { key: 'archive_retention_days', label: '保留天数', required: false },
] as const

/** CSV 列定义中的键名联合类型。 */
type ColumnKey = (typeof CSV_COLUMNS)[number]['key']

// 兼容的历史表头名称映射
const LEGACY_HEADERS: readonly (readonly [string, ColumnKey])[] = [
  ['死区', 'deadband'],
]

// 表头字段名与中文标签到列键的映射
const HEADER_ALIASES = new Map<string, ColumnKey>([
  ...CSV_COLUMNS.flatMap((column) => [
    [column.key, column.key] as const,
    [column.label, column.key] as const,
  ]),
  ...LEGACY_HEADERS,
])

// 导入模板示例数据行
const SAMPLE_ROWS: readonly string[][] = [
  [
    'outlet_temp',
    '出口温度',
    '一号机出风口温度，也称送风温度',
    'ns=2;s=Plant1.Line1.OutletTemp',
    'float',
    '℃',
    '1000',
    '0.5',
    '是',
    '60000',
    '',
  ],
  [
    'run_state',
    '运行状态',
    '',
    'ns=2;s=Plant1.Line1.Running',
    'bool',
    '',
    '1000',
    '0',
    '是',
    '60000',
    '90',
  ],
]

/** 单行原始文本快照，用于预检预览与异常行导出。 */
export interface RawPointRow {
  readonly code: string
  readonly name: string
  readonly address: string
  readonly dataType: string
  readonly unit: string
}

/** 单行点位数据的解析结果。 */
export interface ParsedRow {
  /** 文件中的行号。 */
  line: number
  item: CollectPointImportItemInput | null
  error: string | null
  raw?: RawPointRow | undefined
}

/** 整份点位表格的解析结果。 */
export interface ParseResult {
  rows: ParsedRow[]
  /** 整表级错误原因；存在时 rows 为空。 */
  fatal: string | null
}

const TRUE_WORDS = new Set(['1', 'true', 'yes', '是', 'y', 'on']) // 布尔真值文本集合
const FALSE_WORDS = new Set(['0', 'false', 'no', '否', 'n', 'off']) // 布尔假值文本集合

/**
 * 将单行 CSV 文本拆分为单元格数组，支持引号转义。
 * @param line 单行 CSV 原文
 */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quoted) {
      if (char !== '"') {
        cell += char
      } else if (line[index + 1] === '"') {
        cell += '"'
        index += 1
      } else {
        quoted = false
      }
      continue
    }
    if (char === '"') quoted = true
    else if (char === ',') {
      cells.push(cell)
      cell = ''
    } else cell += char
  }
  cells.push(cell)
  return cells
}

const FORMULA_LEAD = /^[=+\-@\t\r]/ // 可能被表格软件解释为公式的开头字符

/**
 * 对自由文本执行导出防公式注入转义。
 * @param cell 原始单元格文本
 */
function guardText(cell: string): string {
  return FORMULA_LEAD.test(cell) ? `'${cell}` : cell
}

/**
 * 还原导出时添加的防公式前导引号。
 * @param cell 待还原的单元格文本
 */
function unguardText(cell: string): string {
  return cell.startsWith("'") && FORMULA_LEAD.test(cell.slice(1))
    ? cell.slice(1)
    : cell
}

/**
 * 将单元格文本格式化为合法的 CSV 字段。
 * @param cell 待编码的单元格文本
 */
function quote(cell: string): string {
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
}

/**
 * 将整份 CSV 文本解析为记录矩阵。
 * @param text CSV 文件原文
 */
function parseCsvRecords(text: string): string[][] {
  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text
  const records: string[][] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  /** 结束当前行并将有效记录写入结果列表。 */
  const flush = () => {
    cells.push(cell)
    if (records.length === 0 || cells.some((part) => part.trim() !== '')) {
      records.push(cells)
    }
    cells = []
    cell = ''
  }
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (quoted) {
      if (char !== '"') cell += char
      else if (body[index + 1] === '"') {
        cell += '"'
        index += 1
      } else quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === ',') {
      cells.push(cell)
      cell = ''
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && body[index + 1] === '\n') index += 1
      flush()
    } else cell += char
  }
  if (cells.length > 0 || cell !== '') flush()
  return records
}

/**
 * 解析整份 CSV 文件并校验表头与各行点位数据。
 * @param text CSV 文件原文
 */
export function parsePointCsv(text: string): ParseResult {
  const records = parseCsvRecords(text)
  const header = records[0]
  if (header === undefined || header.every((cell) => cell.trim() === '')) {
    return { rows: [], fatal: '文件是空的' }
  }
  return parsePointMatrix(
    header,
    records.slice(1).map((cells, index) => ({
      line: index + 1,
      cells,
    })),
  )
}

/**
 * 解析表头与数据行组成的二维单元格矩阵。
 * @param headerCells 表头单元格列表
 * @param bodyRows 带行号的数据行列表
 */
export function parsePointMatrix(
  headerCells: readonly string[],
  bodyRows: readonly { line: number; cells: readonly string[] }[],
): ParseResult {
  if (headerCells.every((cell) => cell.trim() === '')) {
    return { rows: [], fatal: '文件是空的' }
  }
  const columns = headerCells.map(
    (cell) => HEADER_ALIASES.get(cell.trim()) ?? null,
  )
  const missing = CSV_COLUMNS.filter(
    (column) => column.required && !columns.includes(column.key),
  )
  if (missing.length > 0) {
    return {
      rows: [],
      fatal: `表头缺少必填列：${missing.map((item) => item.label).join('、')}`,
    }
  }
  const rows = bodyRows.map((entry) =>
    parseRow(entry.cells, columns, entry.line),
  )
  return {
    rows,
    fatal: rows.length === 0 ? '文件仅包含表头，未找到数据行' : null,
  }
}

/**
 * 解析单行单元格为点位导入项或行级错误。
 * @param cells 该行单元格列表
 * @param columns 对应列键映射
 * @param line 文件行号
 */
function parseRow(
  cells: readonly string[],
  columns: readonly (ColumnKey | null)[],
  line: number,
): ParsedRow {
  const values = new Map<ColumnKey, string>()
  columns.forEach((key, index) => {
    if (key !== null) values.set(key, (cells[index] ?? '').trim())
  })
  const raw: RawPointRow = {
    code: values.get('code') ?? '',
    name: text(values, 'name'),
    address: values.get('address') ?? '',
    dataType: values.get('data_type') ?? '',
    unit: text(values, 'unit'),
  }
  try {
    return { line, item: buildItem(values), error: null, raw }
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : '当前行解析失败'
    return { line, item: null, error: message, raw }
  }
}

/**
 * 读取并还原自由文本列的单元格取值。
 * @param values 行字段值映射
 * @param key 目标列键
 */
function text(values: Map<ColumnKey, string>, key: ColumnKey): string {
  return unguardText(values.get(key) ?? '')
}

/**
 * 根据行字段值构造点位导入提交项。
 * @param values 行字段值映射
 */
function buildItem(
  values: Map<ColumnKey, string>,
): CollectPointImportItemInput {
  const code = required(values, 'code', '点位编码')
  const problem = pointCodeProblem(code)
  if (problem !== null) throw new Error(`点位编码「${code}」：${problem}`)
  const unit = text(values, 'unit')
  const item: CollectPointImportItemInput = {
    code,
    name: text(values, 'name'),
    description: text(values, 'description'),
    address: values.get('address') ?? '',
    data_type: dataType(values.get('data_type') ?? ''),
    unit: unit === '' ? null : unit,
    ...readSettings(values),
  }
  for (const { key } of CSV_COLUMNS) {
    if (key !== 'code' && !values.get(key)) delete item[key]
  }
  return item
}

/**
 * 解析采样周期、死区、归档与保留天数等数值配置项。
 * @param values 行字段值映射
 */
function readSettings(values: Map<ColumnKey, string>): CollectPointUpdateInput {
  return {
    sampling_interval_ms: positive(
      values.get('sampling_interval_ms') ?? '',
      1000,
      COLLECT_MIN_INTERVAL_MS,
      '采样周期',
    ),
    deadband: nonNegative(values.get('deadband') ?? '', 0, '归档死区'),
    archive_enabled: bool(values.get('archive_enabled') ?? '', true),
    archive_max_interval_ms: positive(
      values.get('archive_max_interval_ms') ?? '',
      60_000,
      COLLECT_MIN_ARCHIVE_HEARTBEAT_MS,
      '归档心跳',
    ),
    archive_retention_days: retention(
      values.get('archive_retention_days') ?? '',
    ),
  }
}

/**
 * 读取必填列取值，为空时抛出校验错误。
 * @param values 行字段值映射
 * @param key 目标列键
 * @param label 列中文标签
 */
function required(
  values: Map<ColumnKey, string>,
  key: ColumnKey,
  label: string,
): string {
  const cell = values.get(key) ?? ''
  if (cell === '') throw new Error(`${label}不能为空`)
  return cell
}

/**
 * 解析数据类型文本，空值默认浮点型。
 * @param cell 数据类型单元格文本
 */
function dataType(cell: string): CollectDataType {
  if (cell === '') return 'float'
  const found = COLLECT_DATA_TYPES.find((type) => type === cell.toLowerCase())
  if (found === undefined) {
    throw new Error(
      `不支持数据类型「${cell}」。可选类型为 ${COLLECT_DATA_TYPES.join(' / ')}。`,
    )
  }
  return found
}

/**
 * 解析布尔配置文本，空值时返回默认结果。
 * @param cell 布尔单元格文本
 * @param fallback 空值默认结果
 */
function bool(cell: string, fallback: boolean): boolean {
  if (cell === '') return fallback
  const word = cell.toLowerCase()
  if (TRUE_WORDS.has(word)) return true
  if (FALSE_WORDS.has(word)) return false
  throw new Error(`「${cell}」不是有效的布尔值，请填写「是」或「否」。`)
}

/**
 * 解析不小于下限的整数配置项。
 * @param cell 数值单元格文本
 * @param fallback 空值默认结果
 * @param floor 允许的最小值
 * @param label 字段中文标签
 */
function positive(
  cell: string,
  fallback: number,
  floor: number,
  label: string,
): number {
  if (cell === '') return fallback
  const value = Number(cell)
  if (!Number.isFinite(value) || value < floor) {
    throw new Error(
      `${label}必须为不小于 ${floor} 的数值，当前值为「${cell}」。`,
    )
  }
  return Math.round(value)
}

/**
 * 解析非负数值配置项。
 * @param cell 数值单元格文本
 * @param fallback 空值默认结果
 * @param label 字段中文标签
 */
function nonNegative(cell: string, fallback: number, label: string): number {
  if (cell === '') return fallback
  const value = Number(cell)
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label}要是不小于 0 的数字，现在是「${cell}」`)
  }
  return value
}

/**
 * 解析保留天数正整数配置项，空值返回 null。
 * @param cell 数值单元格文本
 */
function retention(cell: string): number | null {
  if (cell === '') return null
  const value = Number(cell)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`保留天数要是正整数，现在是「${cell}」`)
  }
  return Math.round(value)
}

/**
 * 返回解析结果中在文件内重复出现的点位编码列表。
 * @param rows 解析后的全部数据行
 */
export function duplicatedCodes(rows: readonly ParsedRow[]): string[] {
  const seen = new Set<string>()
  const duplicated = new Set<string>()
  for (const row of rows) {
    const code = row.item?.code
    if (code === undefined) continue
    if (seen.has(code)) duplicated.add(code)
    seen.add(code)
  }
  return [...duplicated].sort()
}

/**
 * 将记录矩阵序列化为带 UTF-8 BOM 的 CSV 文本。
 * @param rows 待导出的记录矩阵
 */
function csvOf(rows: readonly (readonly string[])[]): string {
  const body = rows.map((row) => row.map(quote).join(',')).join('\r\n')
  return `${BOM}${body}\r\n`
}

/**
 * 生成指定协议的点位批量导入模板 CSV。
 * @param protocol 目标采集协议
 */
export function templateCsv(protocol?: CollectProtocol): string {
  const rows = SAMPLE_ROWS.map((row, index) => {
    if (protocol === 'modbus_tcp') {
      const fields = [...row]
      fields[3] = index === 0 ? 'holding:0:float32' : 'coil:0:bool'
      return fields
    }
    if (protocol === 's7') {
      const fields = [...row]
      fields[3] = index === 0 ? 'DB10:0:float32' : 'DB10:4.0:bool'
      return fields
    }
    if (protocol === 'http') {
      const fields = [...row]
      fields[3] = index === 0 ? '/data/outlet_temp' : '/data/running'
      return fields
    }
    return row
  })
  return csvOf([CSV_COLUMNS.map((column) => column.label), ...rows])
}

/**
 * 将单条点位展开为统一导出列序的单元格数组。
 * @param point 待导出点位
 */
export function pointToExportCells(point: CollectPoint): string[] {
  return [
    point.code,
    guardText(point.name),
    guardText(point.description ?? ''),
    point.address,
    point.data_type,
    guardText(point.unit ?? ''),
    String(point.sampling_interval_ms),
    String(point.deadband),
    point.archive_enabled ? '是' : '否',
    String(point.archive_max_interval_ms),
    point.archive_retention_days === null
      ? ''
      : String(point.archive_retention_days),
  ]
}

/**
 * 将点位列表导出为 CSV 文本。
 * @param points 待导出点位列表
 */
export function pointsToCsv(points: readonly CollectPoint[]): string {
  const rows = points.map(pointToExportCells)
  return csvOf([CSV_COLUMNS.map((column) => column.label), ...rows])
}

/**
 * 将预检未通过的异常行导出为 CSV 文本。
 * @param rows 异常行明细列表
 */
export function errorRowsToCsv(
  rows: readonly {
    line: number
    code: string
    name: string
    address: string
    error: string
  }[],
): string {
  const header = ['行号', '点位编码', '名称', '寻址串', '问题说明']
  const body = rows.map((row) => [
    String(row.line),
    row.code,
    guardText(row.name),
    row.address,
    guardText(row.error),
  ])
  return csvOf([header, ...body])
}
