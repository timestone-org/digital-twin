/** @fileoverview 西门子 S7 点位寻址串的构造、校验与经典记法解析。 */
import type { CollectDataType, DtSelectOption } from '@dt/contracts'

export const S7_AREAS = ['db', 'm', 'i', 'q', 'v'] as const // 支持的 S7 存储区列表
/** S7 存储区类型。 */
export type S7Area = (typeof S7_AREAS)[number]

// 支持的 S7 解码类型列表
export const S7_VALUE_KINDS = [
  'bool',
  'int8',
  'uint8',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'float32',
  'float64',
  'time',
  'string',
  'char',
] as const
/** S7 解码类型。 */
export type S7ValueKind = (typeof S7_VALUE_KINDS)[number]

/** 已解析的规范 S7 寻址信息。 */
export interface ParsedS7Address {
  readonly area: S7Area
  readonly dbNumber: number
  readonly byteOffset: number
  readonly bitOffset: number | null
  readonly kind: S7ValueKind
  readonly strLength: number | null
  readonly byteSize: number
  readonly dataType: CollectDataType
  readonly canonical: string
}

/** S7 寻址串校验结果。 */
export type S7AddressCheck =
  | { dataType: CollectDataType; parsed: ParsedS7Address; error: null }
  | { dataType: null; parsed: null; error: string }

/** 西门子经典地址记法的解析结果。 */
export interface S7ClassicParseResult {
  readonly area: S7Area
  readonly dbNumber: number
  readonly byteOffset: number
  readonly bitOffset: number | null
  readonly kind: S7ValueKind
  readonly strLength: number | null
  readonly ambiguousNote: string | null
}

// 存储区下拉选项
export const S7_AREA_OPTIONS: readonly DtSelectOption[] = [
  { value: 'db', label: 'DB 数据块（DB1..DB65535）' },
  { value: 'm', label: 'M 标志存储区（Merker）' },
  { value: 'i', label: 'I 输入映像区（Input）' },
  { value: 'q', label: 'Q 输出映像区（Output）' },
  { value: 'v', label: 'V 变量存储区（S7-200 Smart）' },
]

// 解码类型下拉选项
export const S7_VALUE_KIND_OPTIONS: readonly DtSelectOption[] = [
  { value: 'bool', label: 'BOOL · 位值（1 bit）' },
  { value: 'int16', label: 'INT · 有符号 16 位（int16 · 2B）' },
  { value: 'uint16', label: 'UINT / WORD · 无符号 16 位（uint16 · 2B）' },
  { value: 'int32', label: 'DINT · 有符号 32 位（int32 · 4B）' },
  { value: 'uint32', label: 'UDINT / DWORD · 无符号 32 位（uint32 · 4B）' },
  { value: 'float32', label: 'REAL · 单精度浮点（float32 · 4B）' },
  { value: 'float64', label: 'LREAL · 双精度浮点（float64 · 8B）' },
  { value: 'int8', label: 'SINT · 有符号 8 位（int8 · 1B）' },
  { value: 'uint8', label: 'BYTE / USINT · 无符号 8 位（uint8 · 1B）' },
  { value: 'time', label: 'TIME · 时间毫秒（time · 4B）' },
  { value: 'string', label: 'STRING[N] · 西门子字符串（N+2 字节）' },
  { value: 'char', label: 'CHAR[N] · 定长字符数组（N 字节）' },
]

// 固定字节宽度的解码类型映射
const FIXED_KINDS = new Map<
  S7ValueKind,
  { readonly width: number; readonly type: CollectDataType }
>([
  ['bool', { width: 1, type: 'bool' }],
  ['int8', { width: 1, type: 'int' }],
  ['uint8', { width: 1, type: 'int' }],
  ['int16', { width: 2, type: 'int' }],
  ['uint16', { width: 2, type: 'int' }],
  ['int32', { width: 4, type: 'int' }],
  ['uint32', { width: 4, type: 'int' }],
  ['float32', { width: 4, type: 'float' }],
  ['float64', { width: 8, type: 'float' }],
  ['time', { width: 4, type: 'int' }],
])

const ADDRESS_SPACE_SIZE = 65_536 // 单区地址空间字节上限
const MAX_STRING_LENGTH = 200 // 字符串类型最大字节长度
const DB_PATTERN = /^db([1-9]\d*)$/ // DB 存储区格式匹配模式
const STR_KIND_PATTERN = /^(string|char)\[([1-9]\d*)\]$/ // 字符串类型格式匹配模式
const INT_PATTERN = /^\d+$/ // 非负整数偏移匹配模式

/**
 * 构造校验失败结果。
 * @param error 错误说明
 */
function invalid(error: string): S7AddressCheck {
  return { dataType: null, parsed: null, error }
}

/**
 * 构造规范 S7 寻址串。
 * @param parts 寻址各段参数
 */
export function formatS7Address(parts: {
  area: S7Area
  dbNumber: number
  byteOffset: number
  bitOffset: number | null
  kind: S7ValueKind
  strLength?: number | null
}): string {
  const areaToken =
    parts.area === 'db' ? `DB${parts.dbNumber}` : parts.area.toUpperCase()
  const offsetToken =
    parts.kind === 'bool'
      ? `${parts.byteOffset}.${parts.bitOffset ?? 0}`
      : String(parts.byteOffset)
  const kindToken =
    parts.kind === 'string' || parts.kind === 'char'
      ? `${parts.kind}[${parts.strLength ?? 32}]`
      : parts.kind
  return `${areaToken}:${offsetToken}:${kindToken}`
}

/**
 * 生成对应的西门子经典地址记法。
 * @param parsed 已解析的 S7 地址
 */
export function classicS7Label(parsed: ParsedS7Address): string {
  const prefix =
    parsed.area === 'db' ? `DB${parsed.dbNumber}.DB` : parsed.area.toUpperCase()
  if (parsed.kind === 'bool') {
    const bit = parsed.bitOffset ?? 0
    return parsed.area === 'db'
      ? `DB${parsed.dbNumber}.DBX${parsed.byteOffset}.${bit}`
      : `${parsed.area.toUpperCase()}${parsed.byteOffset}.${bit}`
  }
  if (parsed.byteSize === 1) return `${prefix}B${parsed.byteOffset}`
  if (parsed.byteSize === 2) return `${prefix}W${parsed.byteOffset}`
  if (parsed.byteSize === 4) return `${prefix}D${parsed.byteOffset}`
  return `${prefix}B${parsed.byteOffset} (${parsed.byteSize}B)`
}

/**
 * 解析并校验规范 S7 寻址串。
 * @param address 待校验的寻址串
 */
export function checkS7Address(address: string): S7AddressCheck {
  const parts = address.trim().toLowerCase().split(':')
  if (parts.length !== 3)
    return invalid(
      '地址必须是 存储区:偏移:类型（如 DB10:0:float32 或 DB10:4.0:bool）',
    )
  const [rawArea = '', rawOffset = '', rawKind = ''] = parts
  const areaInfo = parseArea(rawArea)
  if (typeof areaInfo === 'string') return invalid(areaInfo)
  const kindInfo = parseKind(rawKind)
  if (typeof kindInfo === 'string') return invalid(kindInfo)
  const offsetInfo = parseOffset(rawOffset, kindInfo.kind === 'bool')
  if (typeof offsetInfo === 'string') return invalid(offsetInfo)
  if (offsetInfo.byteOffset + kindInfo.byteSize > ADDRESS_SPACE_SIZE)
    return invalid('数据宽度越过地址空间上限（65536 字节）')
  const parsed: ParsedS7Address = {
    area: areaInfo.area,
    dbNumber: areaInfo.dbNumber,
    byteOffset: offsetInfo.byteOffset,
    bitOffset: offsetInfo.bitOffset,
    kind: kindInfo.kind,
    strLength: kindInfo.strLength,
    byteSize: kindInfo.byteSize,
    dataType: kindInfo.dataType,
    canonical: formatS7Address({
      area: areaInfo.area,
      dbNumber: areaInfo.dbNumber,
      byteOffset: offsetInfo.byteOffset,
      bitOffset: offsetInfo.bitOffset,
      kind: kindInfo.kind,
      strLength: kindInfo.strLength,
    }),
  }
  return { dataType: parsed.dataType, parsed, error: null }
}

/**
 * 解析存储区标识及 DB 编号。
 * @param raw 原始存储区文本
 */
function parseArea(raw: string): { area: S7Area; dbNumber: number } | string {
  if (raw === 'i' || raw === 'q' || raw === 'm' || raw === 'v')
    return { area: raw, dbNumber: 0 }
  const match = DB_PATTERN.exec(raw)
  if (match === null) return '存储区必须是 DB<编号>、I、Q、M 或 V'
  const dbNumber = Number(match[1])
  if (dbNumber < 1 || dbNumber > 65_535) return 'DB 块编号必须在 1..65535'
  return { area: 'db', dbNumber }
}

/**
 * 解析解码类型及其字节宽度与平台数据类型。
 * @param raw 原始类型文本
 */
function parseKind(raw: string):
  | {
      kind: S7ValueKind
      strLength: number | null
      byteSize: number
      dataType: CollectDataType
    }
  | string {
  const fixed = FIXED_KINDS.get(raw as S7ValueKind)
  if (fixed !== undefined) {
    const kind = S7_VALUE_KINDS.find((one) => one === raw) ?? 'float32'
    return {
      kind,
      strLength: null,
      byteSize: fixed.width,
      dataType: fixed.type,
    }
  }
  const match = STR_KIND_PATTERN.exec(raw)
  if (match === null) return 'S7 数据类型不受支持'
  const kind: S7ValueKind = match[1] === 'string' ? 'string' : 'char'
  const length = Number(match[2])
  if (length < 1 || length > MAX_STRING_LENGTH)
    return `字符串长度必须在 1..${MAX_STRING_LENGTH} 字节内`
  return {
    kind,
    strLength: length,
    byteSize: kind === 'string' ? length + 2 : length,
    dataType: 'string',
  }
}

/**
 * 解析字节偏移及可选的位偏移。
 * @param raw 原始偏移文本
 * @param isBool 是否为布尔位地址
 */
function parseOffset(
  raw: string,
  isBool: boolean,
): { byteOffset: number; bitOffset: number | null } | string {
  if (isBool) {
    const segs = raw.split('.')
    if (
      segs.length !== 2 ||
      !INT_PATTERN.test(segs[0] ?? '') ||
      !INT_PATTERN.test(segs[1] ?? '')
    )
      return 'bool 类型偏移必须是 字节.位（如 0.3）'
    const byteOffset = Number(segs[0])
    const bitOffset = Number(segs[1])
    if (byteOffset < 0 || byteOffset >= ADDRESS_SPACE_SIZE)
      return '字节偏移必须在 0..65535'
    if (bitOffset < 0 || bitOffset > 7) return '位偏移必须在 0..7'
    return { byteOffset, bitOffset }
  }
  if (!INT_PATTERN.test(raw)) return '非 bool 类型偏移必须是十进制字节整数'
  const byteOffset = Number(raw)
  if (byteOffset < 0 || byteOffset >= ADDRESS_SPACE_SIZE)
    return '字节偏移必须在 0..65535'
  return { byteOffset, bitOffset: null }
}

const CLASSIC_DB_BIT = /^db([1-9]\d*)\.dbx(\d+)\.([0-7])$/i // DB 位地址经典记法匹配模式
const CLASSIC_DB_NUM = /^db([1-9]\d*)\.db([bwd])(\d+)$/i // DB 数值地址经典记法匹配模式
const CLASSIC_AREA_BIT = /^([iqmv])(\d+)\.([0-7])$/i // 非 DB 位地址经典记法匹配模式
const CLASSIC_AREA_NUM = /^([iqmv])([bwd])(\d+)$/i // 非 DB 数值地址经典记法匹配模式

/**
 * 识别常见西门子经典地址记法并拆分为结构化字段。
 * @param input 原始地址文本
 */
export function parseClassicS7Notation(
  input: string,
): S7ClassicParseResult | null {
  const text = input.trim().replace(/^%/, '')
  const dbBit = CLASSIC_DB_BIT.exec(text)
  if (dbBit !== null) {
    return {
      area: 'db',
      dbNumber: Number(dbBit[1]),
      byteOffset: Number(dbBit[2]),
      bitOffset: Number(dbBit[3]),
      kind: 'bool',
      strLength: null,
      ambiguousNote: null,
    }
  }
  const dbNum = CLASSIC_DB_NUM.exec(text)
  if (dbNum !== null) {
    return numericClassic(
      'db',
      Number(dbNum[1]),
      dbNum[2] ?? 'w',
      Number(dbNum[3]),
    )
  }
  const areaBit = CLASSIC_AREA_BIT.exec(text)
  if (areaBit !== null) {
    const area = toArea(areaBit[1] ?? 'm')
    return {
      area,
      dbNumber: 0,
      byteOffset: Number(areaBit[2]),
      bitOffset: Number(areaBit[3]),
      kind: 'bool',
      strLength: null,
      ambiguousNote: null,
    }
  }
  const areaNum = CLASSIC_AREA_NUM.exec(text)
  if (areaNum !== null) {
    return numericClassic(
      toArea(areaNum[1] ?? 'm'),
      0,
      areaNum[2] ?? 'w',
      Number(areaNum[3]),
    )
  }
  return null
}

/**
 * 将单字母存储区标识规范化为 S7Area。
 * @param raw 原始存储区字符
 */
function toArea(raw: string): S7Area {
  const lower = raw.toLowerCase()
  if (lower === 'i' || lower === 'q' || lower === 'm' || lower === 'v')
    return lower
  return 'm'
}

/**
 * 根据经典地址宽度字符构造默认数值型解析结果。
 * @param area 存储区类型
 * @param dbNumber DB 块编号
 * @param widthCode 宽度标识（b/w/d）
 * @param byteOffset 字节偏移量
 */
function numericClassic(
  area: S7Area,
  dbNumber: number,
  widthCode: string,
  byteOffset: number,
): S7ClassicParseResult {
  const code = widthCode.toLowerCase()
  if (code === 'b') {
    return {
      area,
      dbNumber,
      byteOffset,
      bitOffset: null,
      kind: 'uint8',
      strLength: null,
      ambiguousNote: '字节地址默认按 uint8 填充，如为有符号字节可切为 int8。',
    }
  }
  if (code === 'w') {
    return {
      area,
      dbNumber,
      byteOffset,
      bitOffset: null,
      kind: 'int16',
      strLength: null,
      ambiguousNote: '字地址默认按 int16 填充，如为无符号 WORD 请切为 uint16。',
    }
  }
  return {
    area,
    dbNumber,
    byteOffset,
    bitOffset: null,
    kind: 'float32',
    strLength: null,
    ambiguousNote:
      '双字地址默认按 float32（REAL）填充，如为 DINT / UDINT 请在类型下拉中确认。',
  }
}
