/** @fileoverview 将助手历史来源参数转换为绑定详情契约并校验时间范围。 */
import { COLLECT_AGGREGATES, parseDatasetBindingKey } from '@dt/contracts'
import type {
  ArchiveBindingDetail,
  AssistantToolCall,
  BindingDetail,
  HistoryTimeRange,
} from '@dt/contracts'
import { resolveTrendBucket } from '@/features/trend/trendBucket'

/**
 * 判断值是否为非空普通对象。
 * @param value 待检查的值
 */
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读取并校验非空字符串参数。
 * @param call 工具调用载荷
 * @param key 参数键名
 */
export function bindingText(call: AssistantToolCall, key: string): string {
  const value = call.arguments[key]
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`缺少 ${key}`)
  return value.trim()
}

/**
 * 读取并校验点位绑定键格式。
 * @param call 工具调用载荷
 */
export function pointKey(call: AssistantToolCall): string {
  const key = bindingText(call, 'node_key')
  if (key.indexOf(':') <= 0 || key.endsWith(':'))
    throw new Error('node_key 的格式应为「数据源 ID:点位编码」。')
  return key
}

/**
 * 解析并校验历史查询时间范围。
 * @param value 原始范围参数
 */
function rangeOf(value: unknown): HistoryTimeRange {
  if (!record(value)) throw new Error('历史数据来源必须指定时间范围（range）。')
  if (
    Object.keys(value).some(
      (key) => !['from_ms', 'to_ms', 'last_window', 'limit'].includes(key),
    )
  )
    throw new Error('range 含未知字段')
  const range =
    value.last_window === undefined
      ? absoluteRange(value)
      : relativeRange(value)
  if (value.limit !== undefined)
    throw new Error('时序图不支持 limit 参数，请通过时间范围限制数据量。')
  return range
}

/**
 * 解析并校验相对时间窗口范围。
 * @param value 范围对象
 */
function relativeRange(value: Record<string, unknown>): HistoryTimeRange {
  if (
    typeof value.last_window !== 'string' ||
    !/^[1-9]\d{0,3}[smhd]$/.test(value.last_window)
  )
    throw new Error('last_window 必须为正数时间窗口，例如 30s、15m、2h 或 7d。')
  if (value.from_ms !== undefined || value.to_ms !== undefined)
    throw new Error(
      '相对时间范围（last_window）与绝对时间范围（from_ms、to_ms）不能同时指定。',
    )
  return { lastWindow: value.last_window }
}

/**
 * 解析并校验绝对起止时间戳范围。
 * @param value 范围对象
 */
function absoluteRange(value: Record<string, unknown>): HistoryTimeRange {
  if (
    !validTimestamp(value.from_ms) ||
    !validTimestamp(value.to_ms) ||
    value.from_ms >= value.to_ms
  )
    throw new Error(
      '请使用 UTC 毫秒时间戳指定起止时间，且 from_ms 必须小于 to_ms。',
    )
  return { fromMs: value.from_ms, toMs: value.to_ms }
}

/**
 * 校验值是否为有效的安全整数时间戳。
 * @param value 待检查的值
 */
function validTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Number.isFinite(new Date(value).getTime())
  )
}

/**
 * 构造归档或台账来源的历史绑定详情。
 * @param call 工具调用载荷
 * @param kind 历史来源类别
 */
export function historyDetail(
  call: AssistantToolCall,
  kind: 'archive' | 'dataset',
): BindingDetail {
  const range = rangeOf(call.arguments.range)
  if (kind === 'dataset') {
    const datasetKey = bindingText(call, 'dataset_key')
    if (parseDatasetBindingKey(datasetKey) === null)
      throw new Error('dataset_key 必须是 ds:台账编码:列key')
    if (
      ['aggregate', 'interval', 'timezone'].some(
        (key) => call.arguments[key] !== undefined,
      )
    )
      throw new Error('台账来源不支持归档分桶参数')
    return { datasetKey, range }
  }
  return archiveDetail(call, range)
}

/**
 * 构造归档来源的绑定详情并校验可选分桶与时区参数。
 * @param call 工具调用载荷
 * @param range 已校验的时间范围
 */
function archiveDetail(
  call: AssistantToolCall,
  range: HistoryTimeRange,
): ArchiveBindingDetail {
  const detail: ArchiveBindingDetail = { nodeKey: pointKey(call), range }
  if (call.arguments.aggregate !== undefined) {
    const aggregate = COLLECT_AGGREGATES.find(
      (one) => one === call.arguments.aggregate,
    )
    if (aggregate === undefined)
      throw new Error('aggregate 必须是 avg / max / min / sum / count')
    detail.aggregate = aggregate
  }
  if (call.arguments.interval !== undefined) {
    const interval = bindingText(call, 'interval')
    if (resolveTrendBucket(1, interval)?.value !== interval)
      throw new Error('不支持指定的聚合间隔（interval）。')
    detail.interval = interval
  }
  if (call.arguments.timezone !== undefined) {
    const timezone = bindingText(call, 'timezone')
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone }).format(0)
    } catch {
      throw new Error('timezone 必须是有效的 IANA 时区')
    }
    detail.timezone = timezone
  }
  return detail
}
