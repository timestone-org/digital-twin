/**
 * @fileoverview 西门子 S7 DB 块批量建点解析器（纯前端）：
 * 1) 解析 TIA Portal 导出的 DB 源码（STL/SCL）或 Excel/Tab 变量表，按西门子
 *    非优化 DB 对齐规则自动推算偏移量；
 * 2) 按起始字节与步长快速生成连续偏移点位阵列。
 */
import type { CollectDataType } from '@dt/contracts'
import { suggestCode } from './browseTree'
import {
  checkS7Address,
  classicS7Label,
  formatS7Address,
  type S7Area,
  type S7ValueKind,
} from './s7Address'

export interface S7BatchDraft {
  /** 行标识，确保 v-for 键稳定且不依赖索引。 */
  readonly id: string
  readonly address: string
  readonly classic: string
  readonly name: string
  readonly code: string
  readonly description: string
  readonly fieldType: CollectDataType
  readonly s7Kind: string
}

export interface S7DbParseResult {
  readonly rows: S7BatchDraft[]
  readonly skippedLines: number
  readonly error: string | null
}

const SCL_LINE =
  /^"?([^":;\t]+?)"?\s*:\s*([A-Za-z0-9_]+(?:\s*\[\s*\d+\s*\])?)\s*(?::=[^;/]+)?\s*;?(?:\s*\/\/\s*(.*))?$/
const EXPLICIT_OFFSET = /^(\d+)(?:\.([0-7]))?$/
const STRING_DECL = /^(?:string|char)\s*\[\s*(\d+)\s*\]$/i
const BOILERPLATE_EXACT = new Set([
  '',
  'VAR',
  'STRUCT',
  'END_STRUCT;',
  'END_STRUCT',
  'END_VAR',
  'BEGIN',
  'END_DATA_BLOCK',
])
const BOILERPLATE_PREFIXES = ['//', '(*', '{', 'DATA_BLOCK', 'TITLE', 'VERSION']

interface ResolvedType {
  readonly kind: S7ValueKind
  readonly strLength: number | null
  readonly byteSize: number
  readonly dataType: CollectDataType
  readonly alignEven: boolean
}

interface ParsedLine {
  readonly rawName: string
  readonly resolved: ResolvedType
  readonly explicitOffset: {
    byteOffset: number
    bitOffset: number | null
  } | null
  readonly comment: string
}

interface AlignCursor {
  byte: number
  bit: number
  inBoolPack: boolean
}

const TYPE_ALIASES: Readonly<Record<string, ResolvedType>> = {
  bool: {
    kind: 'bool',
    strLength: null,
    byteSize: 1,
    dataType: 'bool',
    alignEven: false,
  },
  byte: {
    kind: 'uint8',
    strLength: null,
    byteSize: 1,
    dataType: 'int',
    alignEven: false,
  },
  usint: {
    kind: 'uint8',
    strLength: null,
    byteSize: 1,
    dataType: 'int',
    alignEven: false,
  },
  uint8: {
    kind: 'uint8',
    strLength: null,
    byteSize: 1,
    dataType: 'int',
    alignEven: false,
  },
  sint: {
    kind: 'int8',
    strLength: null,
    byteSize: 1,
    dataType: 'int',
    alignEven: false,
  },
  int8: {
    kind: 'int8',
    strLength: null,
    byteSize: 1,
    dataType: 'int',
    alignEven: false,
  },
  int: {
    kind: 'int16',
    strLength: null,
    byteSize: 2,
    dataType: 'int',
    alignEven: true,
  },
  int16: {
    kind: 'int16',
    strLength: null,
    byteSize: 2,
    dataType: 'int',
    alignEven: true,
  },
  uint: {
    kind: 'uint16',
    strLength: null,
    byteSize: 2,
    dataType: 'int',
    alignEven: true,
  },
  word: {
    kind: 'uint16',
    strLength: null,
    byteSize: 2,
    dataType: 'int',
    alignEven: true,
  },
  uint16: {
    kind: 'uint16',
    strLength: null,
    byteSize: 2,
    dataType: 'int',
    alignEven: true,
  },
  dint: {
    kind: 'int32',
    strLength: null,
    byteSize: 4,
    dataType: 'int',
    alignEven: true,
  },
  int32: {
    kind: 'int32',
    strLength: null,
    byteSize: 4,
    dataType: 'int',
    alignEven: true,
  },
  udint: {
    kind: 'uint32',
    strLength: null,
    byteSize: 4,
    dataType: 'int',
    alignEven: true,
  },
  dword: {
    kind: 'uint32',
    strLength: null,
    byteSize: 4,
    dataType: 'int',
    alignEven: true,
  },
  uint32: {
    kind: 'uint32',
    strLength: null,
    byteSize: 4,
    dataType: 'int',
    alignEven: true,
  },
  real: {
    kind: 'float32',
    strLength: null,
    byteSize: 4,
    dataType: 'float',
    alignEven: true,
  },
  float32: {
    kind: 'float32',
    strLength: null,
    byteSize: 4,
    dataType: 'float',
    alignEven: true,
  },
  lreal: {
    kind: 'float64',
    strLength: null,
    byteSize: 8,
    dataType: 'float',
    alignEven: true,
  },
  float64: {
    kind: 'float64',
    strLength: null,
    byteSize: 8,
    dataType: 'float',
    alignEven: true,
  },
  time: {
    kind: 'time',
    strLength: null,
    byteSize: 4,
    dataType: 'int',
    alignEven: true,
  },
}

function resolveType(raw: string): ResolvedType | null {
  const cleaned = raw.trim().toLowerCase()
  const direct = TYPE_ALIASES[cleaned]
  if (direct !== undefined) return direct
  const strMatch = STRING_DECL.exec(cleaned)
  if (strMatch === null) return null
  const length = Number(strMatch[1])
  if (length < 1 || length > 200) return null
  const isString = cleaned.startsWith('string')
  return {
    kind: isString ? 'string' : 'char',
    strLength: length,
    byteSize: isString ? length + 2 : length,
    dataType: 'string',
    alignEven: isString,
  }
}

function isBoilerplateLine(line: string): boolean {
  const upper = line.toUpperCase()
  return (
    BOILERPLATE_EXACT.has(upper) ||
    BOILERPLATE_PREFIXES.some((prefix) => upper.startsWith(prefix))
  )
}

function placeWithExplicit(
  cursor: AlignCursor,
  resolved: ResolvedType,
  explicit: { byteOffset: number; bitOffset: number | null },
): { byteOffset: number; bitOffset: number | null } {
  const byteOffset = explicit.byteOffset
  const bitOffset = resolved.kind === 'bool' ? (explicit.bitOffset ?? 0) : null
  if (resolved.kind === 'bool') {
    cursor.byte = byteOffset + (bitOffset === 7 ? 1 : 0)
    cursor.bit = ((bitOffset ?? 0) + 1) % 8
    cursor.inBoolPack = bitOffset !== 7
  } else {
    cursor.byte = byteOffset + resolved.byteSize
    cursor.bit = 0
    cursor.inBoolPack = false
  }
  return { byteOffset, bitOffset }
}

function placeByAlignment(
  cursor: AlignCursor,
  resolved: ResolvedType,
): { byteOffset: number; bitOffset: number | null } {
  if (resolved.kind === 'bool') {
    const byteOffset = cursor.byte
    const bitOffset = cursor.bit
    cursor.bit += 1
    if (cursor.bit >= 8) {
      cursor.byte += 1
      cursor.bit = 0
      cursor.inBoolPack = false
    } else {
      cursor.inBoolPack = true
    }
    return { byteOffset, bitOffset }
  }
  if (cursor.inBoolPack) {
    cursor.byte += 1
    cursor.bit = 0
    cursor.inBoolPack = false
  }
  if (resolved.alignEven && cursor.byte % 2 === 1) cursor.byte += 1
  const byteOffset = cursor.byte
  cursor.byte += resolved.byteSize
  return { byteOffset, bitOffset: null }
}

function classicLabelOf(address: string): string {
  const checked = checkS7Address(address)
  return checked.parsed !== null ? classicS7Label(checked.parsed) : address
}

function buildSourceDraft(
  dbNumber: number,
  parsed: ParsedLine,
  placement: { byteOffset: number; bitOffset: number | null },
  rowIndex: number,
  romanize?: (value: string) => string,
): S7BatchDraft {
  const { rawName, resolved, comment } = parsed
  const address = formatS7Address({
    area: 'db',
    dbNumber,
    byteOffset: placement.byteOffset,
    bitOffset: placement.bitOffset,
    kind: resolved.kind,
    strLength: resolved.strLength,
  })
  const code =
    suggestCode(rawName, romanize) || `db${dbNumber}_${placement.byteOffset}`
  return {
    id: `${address}#${rowIndex}`,
    address,
    classic: classicLabelOf(address),
    name: comment || rawName,
    code,
    description: comment ? `${rawName}（${comment}）` : rawName,
    fieldType: resolved.dataType,
    s7Kind:
      resolved.strLength !== null
        ? `${resolved.kind}[${resolved.strLength}]`
        : resolved.kind,
  }
}

/**
 * 解析粘贴的 TIA Portal DB 源码或制表符/逗号分隔的变量表。
 * @param dbNumber DB 块编号（1..65535）
 * @param text 原始文本
 * @param romanize 中文转拼音函数
 */
export function parseS7DbSource(
  dbNumber: number,
  text: string,
  romanize?: (value: string) => string,
): S7DbParseResult {
  if (!Number.isInteger(dbNumber) || dbNumber < 1 || dbNumber > 65_535)
    return { rows: [], skippedLines: 0, error: 'DB 块编号必须在 1..65535 之间' }
  const lines = text.split(/\r\n|\n|\r/).map((one) => one.trim())
  const rows: S7BatchDraft[] = []
  let skippedLines = 0
  const cursor: AlignCursor = { byte: 0, bit: 0, inBoolPack: false }

  for (const line of lines) {
    if (isBoilerplateLine(line)) continue
    const parsed = parseOneLine(line)
    if (parsed === null) {
      skippedLines += 1
      continue
    }
    const placement = parsed.explicitOffset
      ? placeWithExplicit(cursor, parsed.resolved, parsed.explicitOffset)
      : placeByAlignment(cursor, parsed.resolved)
    rows.push(
      buildSourceDraft(dbNumber, parsed, placement, rows.length, romanize),
    )
  }
  if (rows.length === 0)
    return {
      rows: [],
      skippedLines,
      error:
        '未解析到有效的 DB 变量定义，请检查格式（例如：OvenTemp : Real; // 炉温）',
    }
  return { rows, skippedLines, error: null }
}

function parseTabLine(line: string): ParsedLine | null {
  const [rawName = '', rawType = '', third = '', fourth = ''] = line
    .split('\t')
    .map((one) => one.trim())
  const resolved = resolveType(rawType)
  if (!rawName || resolved === null) return null
  const offMatch = EXPLICIT_OFFSET.exec(third)
  if (offMatch === null)
    return { rawName, resolved, explicitOffset: null, comment: third }
  return {
    rawName,
    resolved,
    explicitOffset: {
      byteOffset: Number(offMatch[1]),
      bitOffset: offMatch[2] !== undefined ? Number(offMatch[2]) : null,
    },
    comment: fourth,
  }
}

function parseOneLine(line: string): ParsedLine | null {
  if (line.includes('\t')) return parseTabLine(line)
  const scl = SCL_LINE.exec(line)
  if (scl === null) return null
  const rawName = (scl[1] ?? '').trim()
  const resolved = resolveType(scl[2] ?? '')
  if (!rawName || resolved === null) return null
  return {
    rawName,
    resolved,
    explicitOffset: null,
    comment: (scl[3] ?? '').trim(),
  }
}

interface SeriesBatchConfig {
  area: S7Area
  dbNumber: number
  startByte: number
  stepBytes: number
  count: number
  kind: S7ValueKind
  strLength?: number
  codePrefix: string
  namePrefix: string
}

function validateSeriesConfig(config: SeriesBatchConfig): string | null {
  if (config.count < 1 || config.count > 200)
    return '批量生成数量需在 1–200 之间'
  if (config.area === 'db' && (config.dbNumber < 1 || config.dbNumber > 65_535))
    return 'DB 块编号必须在 1..65535 之间'
  if (config.startByte < 0 || config.startByte > 65_535)
    return '起始字节偏移必须在 0..65535 之间'
  return null
}

function seriesPlacement(
  config: SeriesBatchConfig,
  index: number,
  step: number,
): { byteOffset: number; bitOffset: number | null } {
  if (config.kind === 'bool') {
    const totalBit = config.startByte * 8 + index
    return { byteOffset: Math.floor(totalBit / 8), bitOffset: totalBit % 8 }
  }
  return { byteOffset: config.startByte + index * step, bitOffset: null }
}

/** 连续偏移点位阵列生成器。@param config 批量生成配置 */
export function generateS7BatchDrafts(config: SeriesBatchConfig): {
  rows: S7BatchDraft[]
  error: string | null
} {
  const invalid = validateSeriesConfig(config)
  if (invalid !== null) return { rows: [], error: invalid }
  const kindExpr =
    config.kind === 'string' || config.kind === 'char'
      ? `${config.kind}[${config.strLength ?? 32}]`
      : config.kind
  const resolved = resolveType(kindExpr)
  if (resolved === null) return { rows: [], error: '不支持的数据类型或长度' }
  const codeBase = config.codePrefix.trim() || 'point'
  const nameBase = config.namePrefix.trim() || '测点'
  const step = Math.max(1, config.stepBytes)
  const rows: S7BatchDraft[] = []
  for (let index = 0; index < config.count; index += 1) {
    const seq = index + 1
    const placement = seriesPlacement(config, index, step)
    if (placement.byteOffset + resolved.byteSize > 65_536)
      return { rows: [], error: `第 ${seq} 个点位偏移超出 65535 字节上限` }
    const address = formatS7Address({
      area: config.area,
      dbNumber: config.dbNumber,
      byteOffset: placement.byteOffset,
      bitOffset: placement.bitOffset,
      kind: resolved.kind,
      strLength: resolved.strLength,
    })
    rows.push({
      id: `${address}#${seq}`,
      address,
      classic: classicLabelOf(address),
      name: `${nameBase} ${seq}`,
      code: `${codeBase}_${seq}`,
      description: '',
      fieldType: resolved.dataType,
      s7Kind: kindExpr,
    })
  }
  return { rows, error: null }
}
