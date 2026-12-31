/** @fileoverview API 数据源表单边界、探针映射、引用检查与非秘密参数解析。 */
import type {
  ReportApiProbe,
  ReportBody,
  ReportDocument,
  ReportMetric,
} from '@dt/contracts'

/** API 数据源配置项类型。 */
export type ApiSource = NonNullable<ReportBody['api_sources']>[number]
/** API 数据源字段映射项类型。 */
export type ApiColumn = ApiSource['columns'][number]

// 时间窗口过滤模式选项
export const TIME_WINDOW_MODES = [
  { value: 'filter', label: '自动过滤期内数据（推荐）' },
  { value: 'ignore', label: '保留全部返回行（不做时间窗口过滤）' },
  { value: 'strict', label: '严格校验（超出报告期直接报错）' },
] as const

/** 构造空的 API 数据源配置。 */
export function emptySource(): ApiSource {
  return {
    code: '',
    name: '',
    connection: '',
    path: '/',
    method: 'GET',
    query: {},
    body: null,
    rows_pointer: '',
    row_shape: 'auto',
    time_pointer: null,
    time_window_mode: 'filter',
    allow_missing_fields: true,
    columns: [],
    offset: 0,
  }
}

/**
 * 判断取值是否为普通对象记录。
 * @param value 待判断取值
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 将 JSON 文本解析为普通对象，失败时抛出中文错误。
 * @param text 原始 JSON 文本
 * @param label 错误提示用字段标签
 */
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

/**
 * 解析并校验查询参数 JSON 对象，要求所有值为字符串。
 * @param text 查询参数 JSON 文本
 */
export function queryObject(text: string): Record<string, string> {
  const value = jsonObject(text, '查询参数')
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') throw new Error('查询参数的值必须为字符串')
    result[key] = item
  }
  return result
}

/**
 * 校验字符串是否为合法 JSON Pointer。
 * @param pointer 待校验指针字符串
 */
export function validPointer(pointer: string): boolean {
  return (
    (pointer === '' || pointer.startsWith('/')) && !/~(?![01])/u.test(pointer)
  )
}

/**
 * 判断指定 API 数据源是否仍被指标或正文引用。
 * @param document 模板正文文档
 * @param metrics 指标清单
 * @param code API 来源编码
 */
export function sourceIsUsed(
  document: ReportDocument,
  metrics: readonly ReportMetric[],
  code: string,
): boolean {
  const table = `api:${code}`
  if (metrics.some((metric) => metric.table === table)) return true
  /**
   * 递归检查值树中是否引用了目标来源表名。
   * @param value 待检查节点或属性值
   */
  function uses(value: unknown): boolean {
    if (Array.isArray(value)) return value.some((item: unknown) => uses(item))
    if (!isObject(value)) return false
    return value['table'] === table || Object.values(value).some(uses)
  }
  return uses(document)
}

const CODE = /^[A-Za-z_][A-Za-z0-9_]*$/u // 来源与字段编码格式正则
export const MAX_API_SOURCES = 10 // 单份模板允许的 API 来源上限
export const MAX_API_COLUMNS = 300 // 单个 API 来源允许映射的字段上限

/**
 * 校验 API 数据源完整配置，不合法时抛出中文错误。
 * @param source 待校验的 API 数据源
 */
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

/**
 * 校验 API 相对路径格式安全性与合法性。
 * @param value 原始相对路径
 */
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

/**
 * 校验 API 数据源的报告期偏移与根指针配置。
 * @param source 待校验的 API 数据源
 */
function validateMapping(source: ApiSource): void {
  const offset = source.offset ?? 0
  if (!Number.isInteger(offset) || Math.abs(offset) > 120)
    throw new Error('报告期偏移须为 -120 到 120 的整数')
  const pointers = [source.rows_pointer ?? '', source.time_pointer ?? '']
  if (!pointers.every(validPointer))
    throw new Error('JSON Pointer 须为空或以 / 开头；~ 仅使用 ~0 和 ~1 转义')
}

/**
 * 校验 API 数据源的映射字段列表。
 * @param columns 字段映射列表
 */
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

/** 日期变量支持的单位类型。 */
export type DateUnit = 'year' | 'month' | 'day'

/**
 * 构造用于请求参数的日期占位变量。
 * @param unit 日期单位
 * @param shift 相对偏移量
 * @param layout 可选格式模板
 */
export function dateToken(
  unit: DateUnit,
  shift: number,
  layout: string,
): string {
  const moved = shift === 0 ? '' : shift > 0 ? `+${shift}` : String(shift)
  return `{{${unit}${moved}${layout ? `:${layout}` : ''}}}`
}

/**
 * 推断单行列表响应项对应的字段数据类型。
 * @param item 响应样例中的单项值
 */
function listItemType(item: unknown): NonNullable<ApiColumn['data_type']> {
  if (typeof item === 'boolean') return 'boolean'
  if (typeof item === 'number') return 'number'
  if (typeof item === 'string' && item.trim() && !Number.isNaN(Number(item)))
    return 'number'
  if (item === null || typeof item === 'string') return 'text'
  throw new Error('列表的每一项须为数字、文本或是否值')
}

/**
 * 由 JSON 数组样例生成映射字段，同位置优先保留原编码与名称。
 * @param text JSON 列表样例文本
 * @param existing 当前已配置的字段列表
 */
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
 * 将接口探针识别的字段合入映射表，同指针优先保留原编码与名称。
 * @param probe 探针返回结果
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

const MAX_METRIC_NAME = 64 // 自动生成指标名称的最大长度

/**
 * 为来源中尚未建立指标的字段各创建一条取值指标。
 * @param source API 数据源定义
 * @param metrics 已有指标清单
 */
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

/**
 * 生成插入指标数字节点时的默认属性。
 * @param expr 指标引用表达式
 * @param metrics 指标清单
 * @param sources API 数据源清单
 */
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
  const unit = metric?.unit?.trim() ?? ''
  return {
    expr,
    precision: isList ? null : 2,
    ...(unit === '' ? {} : { unit }),
  }
}
