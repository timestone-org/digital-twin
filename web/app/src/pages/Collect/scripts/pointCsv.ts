/**
 * @fileoverview 点位的 CSV 导入导出：模板、解析、校验与回写。
 *
 * 为什么是 CSV 而不是 xlsx：xlsx 要引一个几百 KB 的解析库，而现场拿到的点表
 * 十有八九是从组态软件导出的 CSV。带 BOM 的 UTF-8 CSV 在 Excel 里双击就能开、
 * 改完另存回 CSV，闭环是通的。
 *
 * ⚠ 三处「静默出错数」的坑，逐条都有对应的校验：
 * 1. **BOM**：Excel 存的 UTF-8 CSV 开头有一个 U+FEFF。不剥掉它，第一列表头
 *    就成了「U+FEFF + code」，整表被判为「缺少 code 列」，而肉眼看完全正常。
 * 2. **Excel 的科学计数**：`1E5` 这种寻址串被 Excel 存成 `100000`。这里不做
 *    还原（还原等于猜），但会把它当普通字符串原样上传——错的是导出那一步。
 * 3. **同名编码**：文件内重复与库里已存是两件事，提示必须分开——前者要用户
 *    改文件，后者默认更新非空字段，也可选择跳过。
 */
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

/** UTF-8 BOM。写出去让 Excel 认出编码，读进来先剥掉。 */
const BOM = '\uFEFF'

/** 列名与它在界面上的叫法。顺序就是模板里的列序。 */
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

type ColumnKey = (typeof CSV_COLUMNS)[number]['key']

/** 改过名的旧表头，老模板导回来照样认。 */
const LEGACY_HEADERS: readonly (readonly [string, ColumnKey])[] = [
  ['死区', 'deadband'],
]

/** 表头允许写中文标签，也允许写英文字段名——两种都认。 */
const HEADER_ALIASES = new Map<string, ColumnKey>([
  ...CSV_COLUMNS.flatMap((column) => [
    [column.key, column.key] as const,
    [column.label, column.key] as const,
  ]),
  ...LEGACY_HEADERS,
])

/** 模板里的示例行。有一行样例，用户才知道寻址串长什么样。 */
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

/** 原始文本快照，便于预检预览与异常行导出。 */
export interface RawPointRow {
  readonly code: string
  readonly name: string
  readonly address: string
  readonly dataType: string
  readonly unit: string
}

/** 一行解析结果：要么是可提交的点位，要么是一条看得懂的错。 */
export interface ParsedRow {
  /** 文件里的行号（CSV 从 1 起不含表头；Excel 为工作表实际行号）。 */
  line: number
  item: CollectPointImportItemInput | null
  error: string | null
  raw?: RawPointRow | undefined
}

export interface ParseResult {
  rows: ParsedRow[]
  /** 整表级别的错（缺列、空文件）。有它时 `rows` 一定是空的。 */
  fatal: string | null
}

/** 一个字段被写成的样子 → 布尔。认不出的一律当成没写。 */
const TRUE_WORDS = new Set(['1', 'true', 'yes', '是', 'y', 'on'])
const FALSE_WORDS = new Set(['0', 'false', 'no', '否', 'n', 'off'])

/**
 * 拆一行 CSV，认双引号包裹与 `""` 转义。
 * ⚠ 不用 `split(',')`：寻址串里带逗号是常事（`ns=2;s=A,B`），一刀切会把一列
 * 劈成两列，而多出来的那列会静默顶掉后面所有字段。
 * @param line 一行原文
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

/**
 * ⚠ 名称这类自由文本可能直接来自设备的 BrowseName；以这些字符开头的格子，
 * Excel 打开时会当公式执行（CSV 注入）。导出时垫一个单引号，导入时剥掉。
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/

/** 自由文本格子导出前的防公式处理。 */
function guardText(cell: string): string {
  return FORMULA_LEAD.test(cell) ? `'${cell}` : cell
}

/** 剥掉导出时垫的那个单引号。 */
function unguardText(cell: string): string {
  return cell.startsWith("'") && FORMULA_LEAD.test(cell.slice(1))
    ? cell.slice(1)
    : cell
}

/** 把一格写成 CSV 安全的形式。 */
function quote(cell: string): string {
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
}

/** 按 RFC 4180 扫描整份 CSV 为单元格矩阵，保留双引号内的换行符。 */
function parseCsvRecords(text: string): string[][] {
  // ⚠ 先剥 BOM 再扫描：留着它，第一列表头永远匹配不上
  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text
  const records: string[][] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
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
 * 解析整份 CSV。
 * @param text 文件原文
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
 * 解析二维单元格矩阵（CSV 与 Excel 工作簿共用同一套表头与字段校验规则）。
 * @param headerCells 表头单元格
 * @param bodyRows 带行号的数据行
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

/** 自由文本列的取值，剥掉导出时垫的防公式单引号。 */
function text(values: Map<ColumnKey, string>, key: ColumnKey): string {
  return unguardText(values.get(key) ?? '')
}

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

function required(
  values: Map<ColumnKey, string>,
  key: ColumnKey,
  label: string,
): string {
  const cell = values.get(key) ?? ''
  if (cell === '') throw new Error(`${label}不能为空`)
  return cell
}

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

function bool(cell: string, fallback: boolean): boolean {
  if (cell === '') return fallback
  const word = cell.toLowerCase()
  if (TRUE_WORDS.has(word)) return true
  if (FALSE_WORDS.has(word)) return false
  throw new Error(`「${cell}」不是有效的布尔值，请填写「是」或「否」。`)
}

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

function nonNegative(cell: string, fallback: number, label: string): number {
  if (cell === '') return fallback
  const value = Number(cell)
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label}要是不小于 0 的数字，现在是「${cell}」`)
  }
  return value
}

function retention(cell: string): number | null {
  if (cell === '') return null
  const value = Number(cell)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`保留天数要是正整数，现在是「${cell}」`)
  }
  return Math.round(value)
}

/** 找出文件里自己撞了的编码。⚠ 与「库里已存」是两件事，提示分开给。 */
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

function csvOf(rows: readonly (readonly string[])[]): string {
  const body = rows.map((row) => row.map(quote).join(',')).join('\r\n')
  // ⚠ BOM 不能省：没有它，Excel 按本地代码页解，中文表头全是乱码
  return `${BOM}${body}\r\n`
}

/** 批量导入用的模板：一行表头 + 两行协议对应样例。 */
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

/** 把一条现有点位展开为导入导出统一列序的单元格。 */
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
 * 把现有点位导成同一套列的 CSV，改完能原样导回来。
 * @param points 要导出的点位
 */
export function pointsToCsv(points: readonly CollectPoint[]): string {
  const rows = points.map(pointToExportCells)
  return csvOf([CSV_COLUMNS.map((column) => column.label), ...rows])
}

/**
 * 将预检未通过的行导出为 CSV，方便在 Excel 中集中修正后重新导入。
 * @param rows 异常行明细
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
