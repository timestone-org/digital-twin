/** @fileoverview 点位 Excel 工作簿的模板生成、现有点位导出与上传解析。 */
import type { CollectPoint, CollectProtocol } from '@dt/contracts'
import type ExcelJS from 'exceljs'

import { checkXlsxArchive } from '@/utils/checkXlsxArchive'
import { downloadBytes } from '@/utils/downloadJson'
import { CSV_COLUMNS, parsePointMatrix, type ParseResult } from './pointCsv'

export const POINT_SHEET_NAME = '点位清单' // 点位清单工作表名
const GUIDE_SHEET_NAME = '填写说明' // 填写说明工作表名
const MAX_WORKBOOK_ROWS = 5001 // 单次导入允许的最大工作表行数
const MAX_WORKSHEETS = 10 // 工作簿允许的最大工作表数量
const VALIDATION_ROW_END = 501 // 下拉校验覆盖的默认结束行号

// 点位清单各列宽度
const COLUMN_WIDTHS = [24, 22, 30, 30, 14, 12, 16, 14, 10, 16, 14] as const
const TEXT_COLUMN_INDICES = [1, 2, 3, 4, 6] as const // 需设为文本格式的列序号
const DATA_TYPE_COLUMN_INDEX = 5 // 数据类型列序号
const ARCHIVE_COLUMN_INDEX = 9 // 归档开关列序号

// 各协议导出模板文件名前缀
const PROTOCOL_FILE_PREFIX: Record<CollectProtocol, string> = {
  opcua: 'OPCUA-',
  modbus_tcp: 'Modbus-',
  http: 'HTTP-',
  s7: '西门子S7-',
}

// 各协议的寻址填写说明
const PROTOCOL_ADDRESS_GUIDE: Record<
  CollectProtocol,
  readonly [string, string][]
> = {
  s7: [
    [
      '西门子 S7 寻址串格式',
      '统一为「存储区:偏移:解码类型」，例如 DB10:0:float32、DB10:4:int16、DB10:10.0:bool、DB10:12:string[20]、V:100:float32、M:0.0:bool。',
    ],
    [
      '支持存储区与解码类型',
      '存储区：DB<1..65535>、M、I、Q、V（S7-200 Smart）；解码类型：bool、int8、uint8、int16、uint16、int32、uint32、float32、float64、time、string[1..200]、char[1..200]。',
    ],
    [
      '西门子 PLC 注意事项',
      'S7-1200/1500 须在 TIA Portal 中关闭目标 DB 块的「优化的块访问」并开启「允许来自远程对象的 PUT/GET 通信访问」。系统会自动将 S7 解码类型映射为平台数据类型（float/int/bool/string）。',
    ],
  ],
  modbus_tcp: [
    [
      'Modbus TCP 寻址串格式',
      '零基偏移：「区域:起始地址:解码类型」，例如 holding:0:float32、input:2:int16、coil:0:bool、discrete:1:bool。',
    ],
    [
      '支持区域与解码类型',
      'holding / input 支持 uint16、int16、uint32、int32、float32、float64；coil / discrete 仅支持 bool。',
    ],
  ],
  http: [
    [
      'HTTP JSON 寻址串格式',
      '采用 RFC 6901 JSON Pointer，例如 /data/outlet_temp、/sensors/0/value；~0 表示 ~，~1 表示 /；根标量填 $。',
    ],
  ],
  opcua: [
    [
      'OPC UA 寻址串格式',
      '填写节点 NodeId，例如 ns=2;s=Plant1.Line1.OutletTemp 或 ns=2;i=1001。',
    ],
  ],
}

// 各协议的模板示例行
const WORKBOOK_SAMPLES: Readonly<
  Record<CollectProtocol, readonly (readonly string[])[]>
> = {
  s7: [
    [
      'oven_temp',
      '炉膛温度',
      '1号加热区温度（REAL）',
      'DB10:0:float32',
      'float',
      '℃',
      '1000',
      '0.5',
      '是',
      '60000',
      '',
    ],
    [
      'motor_rpm',
      '主轴转速',
      '有符号 16 位整数（INT）',
      'DB10:4:int16',
      'int',
      'r/min',
      '1000',
      '1',
      '是',
      '60000',
      '',
    ],
    [
      'produced_count',
      '累计产量',
      '无符号 32 位整数（UDINT）',
      'DB10:6:uint32',
      'int',
      '件',
      '1000',
      '0',
      '是',
      '60000',
      '180',
    ],
    [
      'line_running',
      '产线运行状态',
      'DB10.DBX10.0 位信号（BOOL）',
      'DB10:10.0:bool',
      'bool',
      '',
      '1000',
      '0',
      '是',
      '60000',
      '90',
    ],
    [
      'batch_no',
      '当前批次号',
      '西门子 STRING[20] 字符串',
      'DB10:12:string[20]',
      'string',
      '',
      '2000',
      '0',
      '否',
      '60000',
      '',
    ],
    [
      'smart_pressure',
      '供气压力（V区示例）',
      'S7-200 Smart V 存储区（VD100）',
      'V:100:float32',
      'float',
      'kPa',
      '1000',
      '0.2',
      '是',
      '60000',
      '',
    ],
  ],
  modbus_tcp: [
    [
      'outlet_temp',
      '出口温度',
      '保持寄存器浮点（32位占2寄存器）',
      'holding:0:float32',
      'float',
      '℃',
      '1000',
      '0.5',
      '是',
      '60000',
      '',
    ],
    [
      'inlet_rpm',
      '进风转速',
      '输入寄存器 16 位有符号整数',
      'input:2:int16',
      'int',
      'r/min',
      '1000',
      '1',
      '是',
      '60000',
      '',
    ],
    [
      'pump_run',
      '水泵运行',
      '线圈状态位',
      'coil:0:bool',
      'bool',
      '',
      '1000',
      '0',
      '是',
      '60000',
      '90',
    ],
    [
      'alarm_flag',
      '故障告警',
      '离散输入位',
      'discrete:1:bool',
      'bool',
      '',
      '1000',
      '0',
      '是',
      '60000',
      '90',
    ],
  ],
  http: [
    [
      'outlet_temp',
      '出口温度',
      '响应体中的浮点字段',
      '/data/outlet_temp',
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
      '响应体中的布尔字段',
      '/data/running',
      'bool',
      '',
      '1000',
      '0',
      '是',
      '60000',
      '90',
    ],
    [
      'batch_no',
      '批次号',
      '响应体中的文本字段',
      '/data/batch_no',
      'string',
      '',
      '5000',
      '0',
      '否',
      '60000',
      '',
    ],
  ],
  opcua: [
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
    [
      'produced_count',
      '累计产量',
      '整数计数器示例',
      'ns=2;s=Plant1.Line1.Counter',
      'int',
      '件',
      '1000',
      '0',
      '是',
      '60000',
      '180',
    ],
  ],
}

/**
 * 获取与指定协议匹配的模板示例行。
 * @param protocol 采集协议类型
 */
export function workbookSampleRows(
  protocol?: CollectProtocol,
): readonly (readonly string[])[] {
  return WORKBOOK_SAMPLES[protocol ?? 'opcua']
}

/**
 * 在工作簿中创建带统一样式表头的工作表。
 * @param book 目标工作簿
 * @param name 工作表名称
 * @param headers 表头列名列表
 * @param widths 各列宽度列表
 */
function createStyledSheet(
  book: ExcelJS.Workbook,
  name: string,
  headers: readonly string[],
  widths: readonly number[],
): ExcelJS.Worksheet {
  const sheet = book.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
  })
  sheet.columns = headers.map((header, index) => ({
    header,
    width: widths[index] ?? 18,
  }))
  const headerRow = sheet.getRow(1)
  headerRow.height = 28
  headerRow.eachCell((cell) => {
    cell.font = {
      name: 'Microsoft YaHei',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    }
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E3A5F' },
    }
    cell.alignment = { vertical: 'middle', horizontal: 'left' }
  })
  return sheet
}

/**
 * 为点位清单工作表应用筛选、样式与下拉校验规则。
 * @param sheet 点位清单工作表
 * @param validationUntil 下拉校验覆盖的结束行号
 */
function applyPointSheetFormatting(
  sheet: ExcelJS.Worksheet,
  validationUntil: number,
): void {
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(2, sheet.rowCount), column: CSV_COLUMNS.length },
  }
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    row.height = 24
    row.eachCell((cell) => {
      cell.font = {
        name: 'Microsoft YaHei',
        size: 10,
        color: { argb: 'FF1F2937' },
      }
      cell.alignment = { vertical: 'middle' }
      if (rowNumber % 2 === 0) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        }
      }
    })
  })
  for (const columnIndex of TEXT_COLUMN_INDICES) {
    sheet.getColumn(columnIndex).numFmt = '@'
  }
  for (let rowIndex = 2; rowIndex <= validationUntil; rowIndex += 1) {
    sheet.getCell(rowIndex, DATA_TYPE_COLUMN_INDEX).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"float,int,bool,string"'],
      showErrorMessage: true,
      errorTitle: '数据类型',
      error:
        '请选择 float、int、bool 或 string（S7 / Modbus 新增点位可留空自动推导）',
    }
    sheet.getCell(rowIndex, ARCHIVE_COLUMN_INDEX).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"是,否"'],
      showErrorMessage: true,
      errorTitle: '归档开关',
      error: '请选择「是」或「否」',
    }
  }
}

/**
 * 向工作簿添加与协议对应的填写说明工作表。
 * @param book 目标工作簿
 * @param protocol 采集协议类型
 */
function addGuideSheet(
  book: ExcelJS.Workbook,
  protocol?: CollectProtocol,
): void {
  const guide = createStyledSheet(
    book,
    GUIDE_SHEET_NAME,
    ['项目 / 列名', '填写规则与说明'],
    [26, 92],
  )
  const protocolGuide =
    PROTOCOL_ADDRESS_GUIDE[protocol ?? 'opcua'] ?? PROTOCOL_ADDRESS_GUIDE.opcua
  guide.addRows([
    [
      '使用方式',
      '在「点位清单」工作表中按列填写点位，保留第一行表头（勿重复列名），可直接覆盖或删除示例行。上传支持 .xlsx 与 UTF-8 CSV。',
    ],
    [
      '点位编码（必填）',
      '同一数据源内唯一，用于绑定历史数据与大屏组件，创建后不可修改。允许 ASCII 可见字符（不含空格与冒号），长度 1–64。',
    ],
    ['名称（新增必填）', '点位展示名称。更新已有点位时留空表示保留原值。'],
    ['描述（可选）', '设备位置、工艺用途或别名，方便后续检索。'],
    [
      '寻址串（新增必填）',
      '采集协议对应的物理或逻辑地址，格式请见下方当前协议说明。',
    ],
    ...protocolGuide,
    [
      '数据类型（可选）',
      '可选 float / int / bool / string；S7 与 Modbus TCP 点位留空时可按寻址串自动推导，若填写则须与寻址串一致。',
    ],
    [
      '单位 / 采样周期 / 归档参数',
      '采样周期(ms) 默认 1000（≥ 50）；归档死区默认 0（≥ 0）；归档填「是」或「否」；归档心跳(ms) 默认 60000；保留天数留空表示使用全局保留策略。',
    ],
    [
      '重复与增量更新规则',
      '文件内出现重复编码会被拦截；库里已存在的编码默认仅更新非空字段（0 与「否」为有效值），也可以在导入弹窗勾选「跳过已有点位编码」。',
    ],
  ])
  guide.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    row.height = 38
    row.eachCell((cell) => {
      cell.font = {
        name: 'Microsoft YaHei',
        size: 10,
        color: { argb: 'FF1F2937' },
      }
      cell.alignment = { vertical: 'middle', wrapText: true }
      if (rowNumber % 2 === 0) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        }
      }
    })
  })
}

/**
 * 根据给定数据行生成点位 Excel 工作簿字节数据。
 * @param rows 待写入的点位行数据
 * @param protocol 采集协议类型
 */
async function writePointWorkbook(
  rows: readonly (readonly string[])[],
  protocol?: CollectProtocol,
): Promise<Uint8Array<ArrayBuffer>> {
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  book.creator = 'DigitalTwin'
  book.created = new Date()
  const sheet = createStyledSheet(
    book,
    POINT_SHEET_NAME,
    CSV_COLUMNS.map((column) => column.label),
    COLUMN_WIDTHS,
  )
  for (const row of rows) sheet.addRow([...row])
  const validationUntil = Math.max(VALIDATION_ROW_END, rows.length + 100)
  applyPointSheetFormatting(sheet, validationUntil)
  addGuideSheet(book, protocol)
  return new Uint8Array(await book.xlsx.writeBuffer())
}

/**
 * 生成指定协议的点位导入 Excel 模板数据。
 * @param protocol 采集协议类型
 */
export function buildPointTemplateWorkbook(
  protocol?: CollectProtocol,
): Promise<Uint8Array<ArrayBuffer>> {
  return writePointWorkbook(workbookSampleRows(protocol), protocol)
}

/**
 * 将现有点位列表构建为可重新导入的 Excel 工作簿数据。
 * @param points 现有点位列表
 * @param protocol 采集协议类型
 */
export function buildPointsExportWorkbook(
  points: readonly CollectPoint[],
  protocol?: CollectProtocol,
): Promise<Uint8Array<ArrayBuffer>> {
  const rows = points.map((point) => [
    point.code,
    point.name,
    point.description ?? '',
    point.address,
    point.data_type,
    point.unit ?? '',
    String(point.sampling_interval_ms),
    String(point.deadband),
    point.archive_enabled ? '是' : '否',
    String(point.archive_max_interval_ms),
    point.archive_retention_days === null
      ? ''
      : String(point.archive_retention_days),
  ])
  return writePointWorkbook(rows, protocol)
}

/**
 * 触发下载指定协议的点位导入 Excel 模板。
 * @param protocol 采集协议类型
 */
export async function downloadPointTemplateXlsx(
  protocol?: CollectProtocol,
): Promise<void> {
  const bytes = await buildPointTemplateWorkbook(protocol)
  const prefix = protocol ? PROTOCOL_FILE_PREFIX[protocol] : ''
  downloadBytes(
    new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `${prefix}点位导入模板.xlsx`,
  )
}

/**
 * 触发下载当前数据源点位清单 Excel 文件。
 * @param points 待导出的点位列表
 * @param sourceCode 数据源编码
 * @param protocol 采集协议类型
 */
export async function downloadPointsExportXlsx(
  points: readonly CollectPoint[],
  sourceCode: string,
  protocol?: CollectProtocol,
): Promise<void> {
  const bytes = await buildPointsExportWorkbook(points, protocol)
  downloadBytes(
    new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `${sourceCode}-点位清单.xlsx`,
  )
}

/**
 * 提取对象类型单元格的文本内容。
 * @param value 对象型单元格值
 */
function readObjectCellText(
  value: Exclude<
    ExcelJS.CellValue,
    null | undefined | string | number | boolean | Date
  >,
): string {
  if ('richText' in value && Array.isArray(value.richText)) {
    return value.richText.map((part) => part.text).join('')
  }
  if ('result' in value) {
    const result = value.result
    if (result === null || result === undefined) return ''
    if (typeof result === 'object' && 'error' in result) return ''
    return readCellText(result)
  }
  if ('text' in value && typeof value.text === 'string') return value.text
  return ''
}

/**
 * 将任意单元格值转换为文本字符串。
 * @param value 单元格原始值
 */
function readCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') return readObjectCellText(value)
  return ''
}

/**
 * 提取工作表的表头与非空数据行。
 * @param sheet 目标工作表
 */
function extractSheetRows(sheet: ExcelJS.Worksheet): {
  headerCells: string[]
  bodyRows: { line: number; cells: string[] }[]
} {
  const headerRow = sheet.getRow(1)
  const columnCount = Math.max(headerRow.cellCount, CSV_COLUMNS.length)
  const headerCells: string[] = []
  for (let col = 1; col <= columnCount; col += 1) {
    headerCells.push(readCellText(headerRow.getCell(col).value))
  }
  const bodyRows: { line: number; cells: string[] }[] = []
  for (let rowIndex = 2; rowIndex <= sheet.rowCount; rowIndex += 1) {
    const row = sheet.getRow(rowIndex)
    const cells: string[] = []
    for (let col = 1; col <= columnCount; col += 1) {
      cells.push(readCellText(row.getCell(col).value))
    }
    if (cells.every((cell) => cell.trim() === '')) continue
    bodyRows.push({ line: rowIndex, cells })
  }
  return { headerCells, bodyRows }
}

/**
 * 解析上传的 Excel 点位表字节内容并执行字段校验。
 * @param buffer 上传文件的二进制内容
 */
export async function parsePointWorkbookBuffer(
  buffer: ArrayBuffer,
): Promise<ParseResult> {
  try {
    await checkXlsxArchive(buffer)
  } catch (caught) {
    return {
      rows: [],
      fatal:
        caught instanceof Error
          ? caught.message
          : 'Excel 文件内容过大、加密或损坏，请使用未加密的 .xlsx 工作簿',
    }
  }
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  try {
    await book.xlsx.load(buffer)
  } catch {
    return {
      rows: [],
      fatal: 'Excel 文件读取失败，请确认是未加密的 .xlsx 工作簿',
    }
  }
  if (book.worksheets.length === 0) {
    return { rows: [], fatal: 'Excel 文件中没有工作表' }
  }
  if (book.worksheets.length > MAX_WORKSHEETS) {
    return { rows: [], fatal: 'Excel 工作表数量过多，请精简后再导入' }
  }
  const sheet = book.getWorksheet(POINT_SHEET_NAME) ?? book.worksheets[0]
  if (sheet === undefined) {
    return { rows: [], fatal: '未找到可读取的工作表' }
  }
  if (sheet.rowCount > MAX_WORKBOOK_ROWS) {
    return {
      rows: [],
      fatal: `单次导入行数不能超过 ${MAX_WORKBOOK_ROWS - 1} 行，请分批拆分文件`,
    }
  }
  const { headerCells, bodyRows } = extractSheetRows(sheet)
  return parsePointMatrix(headerCells, bodyRows)
}

/**
 * 解析用户选择的 Excel 点位文件。
 * @param file 上传的 Excel 文件
 */
export async function parsePointWorkbook(file: File): Promise<ParseResult> {
  return parsePointWorkbookBuffer(await file.arrayBuffer())
}
