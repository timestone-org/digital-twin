/** @fileoverview API 数据源表单边界、探针映射、引用检查与非秘密参数解析。 */
import type {
  ReportApiProbe,
  ReportBody,
  ReportDocument,
  ReportMetric,
} from '@dt/contracts'

export type ApiSource = NonNullable<ReportBody['api_sources']>[number]
export type ApiColumn = ApiSource['columns'][number]

export const TIME_WINDOW_MODES = [
  { value: 'filter', label: '自动过滤期内数据（推荐）' },
  { value: 'ignore', label: '保留全部返回行（不做时间窗口过滤）' },
  { value: 'strict', label: '严格校验（超出报告期直接报错）' },
] as const

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function jsonObject(
  text: string,
  label: string,
): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(text || '{}')
  } catch {
    throw new Error(`${label}必须为有效的 JSON 对象`)
  }
  if (!isObject(value)) throw new Error(`${label}必须为 JSON 对象`)
  return value
}

export function queryObject(text: string): Record<string, string> {
  const value = jsonObject(text, '查询参数')
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') throw new Error('查询参数的值必须为字符串')
    result[key] = item
  }
  return result
}

export function validPointer(pointer: string): boolean {
  return (
    (pointer === '' || pointer.startsWith('/')) && !/~(?![01])/u.test(pointer)
  )
}

export function sourceIsUsed(
  document: ReportDocument,
  metrics: readonly ReportMetric[],
  code: string,
): boolean {
  const table = `api:${code}`
  if (metrics.some((metric) => metric.table === table)) return true
  function uses(value: unknown): boolean {
    if (Array.isArray(value)) return value.some((item: unknown) => uses(item))
    if (!isObject(value)) return false
    return value['table'] === table || Object.values(value).some(uses)
  }
  return uses(document)
}

const CODE = /^[A-Za-z_][A-Za-z0-9_]*$/u
/** 单份模板允许配置的第三方 API 来源上限，与后端 `TemplateBody.api_sources` 一致。 */
export const MAX_API_SOURCES = 10
/** 单个来源可映射的字段数，与后端 `api_source.MAX_COLUMNS` 一致。 */
export const MAX_API_COLUMNS = 300

export function validateSource(source: ApiSource): void {
  if (!CODE.test(source.code) || source.code.length > 60)
    throw new Error(
      '来源编码须以英文字母或下划线开头，仅使用字母、数字、下划线，最多 60 字符',
    )
  if (!source.name.trim() || !source.connection)
    throw new Error('请填写来源名称并选择已授权连接')
  validatePath(source.path)
  validateMapping(source)
  validateColumns(source.columns)
}

function validatePath(value: string): void {
  let path: string
  try {
    path = decodeURIComponent(value)
  } catch {
    throw new Error('API 相对路径编码无效')
  }
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    /[\\?#%\s]/u.test(path) ||
    path.split('/').some((part) => part === '.' || part === '..')
  )
    throw new Error('API 路径须以 / 开头，不含完整网址、查询参数或跳转路径')
}

function validateMapping(source: ApiSource): void {
  const offset = source.offset ?? 0
  if (!Number.isInteger(offset) || Math.abs(offset) > 120)
    throw new Error('报告期偏移须为 -120 到 120 的整数')
  const pointers = [source.rows_pointer ?? '', source.time_pointer ?? '']
  if (!pointers.every(validPointer))
    throw new Error('JSON Pointer 须为空或以 / 开头；~ 仅使用 ~0 和 ~1 转义')
}

function validateColumns(columns: readonly ApiColumn[]): void {
  if (!columns.length || columns.length > MAX_API_COLUMNS)
    throw new Error(`请配置 1～${MAX_API_COLUMNS} 个映射字段`)
  const keys = new Set<string>()
  for (const column of columns) {
    if (!CODE.test(column.key) || !column.name.trim() || keys.has(column.key))
      throw new Error('字段编码须以字母或下划线开头且不能重复，字段名称必填')
    if (!validPointer(column.pointer))
      throw new Error(`字段 ${column.name} 的 JSON Pointer 无效`)
    keys.add(column.key)
  }
}

export type DateUnit = 'year' | 'month' | 'day'

/** 拼出日期变量，语法与后端 `api_variable.py` 一致。 */
export function dateToken(
  unit: DateUnit,
  shift: number,
  layout: string,
): string {
  const moved = shift === 0 ? '' : shift > 0 ? `+${shift}` : String(shift)
  return `{{${unit}${moved}${layout ? `:${layout}` : ''}}}`
}

function listItemType(item: unknown): NonNullable<ApiColumn['data_type']> {
  if (typeof item === 'boolean') return 'boolean'
  if (typeof item === 'number') return 'number'
  if (typeof item === 'string' && item.trim() && !Number.isNaN(Number(item)))
    return 'number'
  if (item === null || typeof item === 'string') return 'text'
  throw new Error('列表的每一项须为数字、文本或是否值')
}

/** 由响应样例生成映射列；同位置已有的编码与名称保留，避免断开指标引用。 */
export function columnsFromSample(
  text: string,
  existing: readonly ApiColumn[],
): ApiColumn[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('响应样例须为 JSON 列表')
  }
  if (!Array.isArray(value) || !value.length || value.length > MAX_API_COLUMNS)
    throw new Error(`响应样例须为 1～${MAX_API_COLUMNS} 项的 JSON 列表`)
  const items: unknown[] = value
  return items.map((item, index) => {
    const pointer = `/${index}`
    const kept = existing.find((column) => column.pointer === pointer)
    return {
      key: kept?.key ?? `item_${index + 1}`,
      name: kept?.name ?? `第${index + 1}项`,
      pointer,
      data_type: listItemType(item),
    }
  })
}

/**
 * 将一键接口探针识别的字段合入映射表，同 JSON Pointer 优先保留原编码与中文名称。
 * @param probe 后端探针返回结果
 * @param existing 当前已配置字段
 */
export function columnsFromProbe(
  probe: ReportApiProbe,
  existing: readonly ApiColumn[],
): ApiColumn[] {
  const suggested = probe.suggested_columns ?? []
  const usedKeys = new Set<string>()
  return suggested.slice(0, MAX_API_COLUMNS).map((item, idx) => {
    const kept = existing.find((col) => col.pointer === item.pointer)
    let key = kept?.key ?? item.key
    if (!CODE.test(key) || usedKeys.has(key)) {
      key = `field_${idx + 1}`
      while (usedKeys.has(key)) key = `${key}_x`
    }
    usedKeys.add(key)
    return {
      key,
      name: kept?.name ?? item.name,
      pointer: item.pointer,
      data_type: item.data_type,
    }
  })
}

const MAX_METRIC_NAME = 64

/** 为来源里尚无指标的列各建一条取值指标（支持行对象与单行列表两种形态）。 */
export function metricsForSource(
  source: ApiSource,
  metrics: readonly ReportMetric[],
): ReportMetric[] {
  const table = `api:${source.code}`
  const names = new Set(metrics.map((metric) => metric.name))
  const created: ReportMetric[] = []
  for (const column of source.columns) {
    if (metrics.some((item) => item.table === table && item.key === column.key))
      continue
    const name = `${source.name}_${column.name}`
      .replace(/[{}]/gu, '')
      .slice(0, MAX_METRIC_NAME)
    if (!name || names.has(name)) continue
    names.add(name)
    created.push({
      name,
      table,
      key: column.key,
      mode: 'latest',
      offset: 0,
    })
  }
  return created
}

/** 插入指标数字节点的属性：列表来源的数字按接口原样进正文，其余默认两位小数；带上指标的单位。 */
export function metricRefAttrs(
  expr: string,
  metrics: readonly ReportMetric[],
  sources: readonly ApiSource[],
): { expr: string; precision: number | null; unit?: string } {
  const metric = metrics.find((item) => `{${item.name}}` === expr)
  const isList = sources.some(
    (source) =>
      source.row_shape === 'single' && `api:${source.code}` === metric?.table,
  )
  // 服务端只按节点上的单位排版：不带过去的话，指标上配的单位一处都不显示
  const unit = metric?.unit?.trim() ?? ''
  return {
    expr,
    precision: isList ? null : 2,
    ...(unit === '' ? {} : { unit }),
  }
}
