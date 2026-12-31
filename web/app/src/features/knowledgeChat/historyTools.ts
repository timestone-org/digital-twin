/**
 * @fileoverview 点位历史分桶查询客户端工具，负责校验点位身份、拉取聚合数据并计算序列统计摘要。
 */
import type {
  AssistantToolCall,
  CollectAggregate,
  CollectHistoryBucket,
} from '@dt/contracts'
import { COLLECT_AGGREGATES } from '@dt/contracts'
import { BizError } from '@/api/client'
import { fetchPointAggregate, resolveWindow } from '@/api/pointHistories'
import {
  KB_FALLBACK_HINT,
  resolveLivePoint,
  rethrowCollectError,
  type LivePoint,
} from './liveTools'

export const QUERY_HISTORY = 'collect.query_history' // 历史点位分桶查询工具名
export const HISTORY_TOOLS = [QUERY_HISTORY] as const // 历史查询客户端工具清单

const MAX_HISTORY_KEYS = 10 // 单次历史查询允许的最大点位数
const MAX_BUCKETS_PER_SERIES = 48 // 单条序列回执保留的最大分桶数
const ALLOWED_INTERVALS = ['5m', '15m', '1h', '6h', '1d'] as const // 支持的分桶粒度列表
// 历史分桶全部为空时提示智能体改查知识库报告
const EMPTY_HISTORY_NOTE =
  '指定时间范围内未查到现场仪表点位的历史归档记录（实时点位历史仅保留近期已开启归档的仪表采样）。' +
  '若您在查询日报/周报/月报/年报统计数据（如综合能耗、单耗、产量、同比环比），请立即改调 kb.list_bases 与 kb.search 在知识库报告中查询；' +
  '若确属现场仪表趋势，请调整时间范围或如实告知无数据，严禁编造数值。'

/** 支持的历史分桶时间粒度类型。 */
type AllowedInterval = (typeof ALLOWED_INTERVALS)[number]

/** 单条历史点位序列的汇总统计信息。 */
export interface HistorySeriesSummary {
  valid_count: number
  missing_count: number
  zero_count: number
  sum: number | null
  avg: number | null
  nonzero_avg: number | null
  min: number | null
  min_ts: string | null
  max: number | null
  max_ts: string | null
}

/** 单条历史点位序列的查询回执条目。 */
export interface HistorySeriesReceipt {
  node_key: string
  name: string
  source_name: string
  unit: string | null
  summary: HistorySeriesSummary
  buckets: { ts: string; value: number | null; samples: number }[]
  omitted_buckets: number
}

/** 历史点位分桶查询的结构化工具回执。 */
export interface HistoryQueryReceipt {
  kind: 'collect.history.v1'
  range_start: string
  range_end: string
  interval: string
  aggregate: string
  timezone: string
  is_truncated: boolean
  series: HistorySeriesReceipt[]
  note?: string
}

/**
 * 将统计数值保留至四位小数。
 * @param value 待舍入的原始数值
 */
function roundStat(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/**
 * 校验并去重历史查询请求中的点位身份列表。
 * @param raw 原始点位身份入参
 */
function parseNodeKeys(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `node_keys 必须是非空数组；请先调用 collect.search_points 获取真实点位身份。${KB_FALLBACK_HINT}`,
    )
  }
  if (raw.length > MAX_HISTORY_KEYS) {
    throw new Error(`单次最多查询 ${MAX_HISTORY_KEYS} 个点位的历史数据。`)
  }
  const unique: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error(
        `node_keys 中的每一项都必须是有效的点位身份字符串，请先调用 collect.search_points 获取；${KB_FALLBACK_HINT}`,
      )
    }
    const key = item.trim()
    if (!unique.includes(key)) unique.push(key)
  }
  return unique
}

/**
 * 从查询参数中解析起止毫秒时间戳范围。
 * @param args 工具调用入参对象
 */
function parseTimeBounds(args: Record<string, unknown>): {
  fromMs: number
  toMs: number
} {
  const startRaw = args.range_start
  const endRaw = args.range_end
  const hasStart = typeof startRaw === 'string' && startRaw.trim() !== ''
  const hasEnd = typeof endRaw === 'string' && endRaw.trim() !== ''
  if (hasStart !== hasEnd) {
    throw new Error(
      `range_start 与 range_end 必须成对提供，或省略两者改用 last_window（如 24h、7d）。${KB_FALLBACK_HINT}`,
    )
  }
  if (hasStart && hasEnd) {
    const fromMs = Date.parse(startRaw)
    const toMs = Date.parse(endRaw)
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
      throw new Error(
        '时间格式无效，请提供合法的 ISO8601/RFC3339 时间戳（如 2026-12-01T00:00:00Z），或省略起止时间改用 last_window。',
      )
    }
    if (fromMs >= toMs) {
      throw new Error(
        `range_start 必须早于 range_end，请修正时间区间后重调；${KB_FALLBACK_HINT}`,
      )
    }
    return { fromMs, toMs }
  }
  const windowText =
    typeof args.last_window === 'string' && args.last_window.trim() !== ''
      ? args.last_window.trim()
      : '24h'
  return resolveWindow({ lastWindow: windowText }, Date.now())
}

/**
 * 校验或按查询跨度推导合适的历史分桶粒度。
 * @param raw 原始粒度参数
 * @param spanMs 查询时间范围跨度毫秒数
 */
function resolveInterval(raw: unknown, spanMs: number): AllowedInterval {
  if (raw !== undefined && raw !== null && raw !== '') {
    if (
      typeof raw === 'string' &&
      ALLOWED_INTERVALS.some((one) => one === raw)
    ) {
      return ALLOWED_INTERVALS.find((one) => one === raw) ?? '1h'
    }
    throw new Error(`不支持的分桶粒度，可选：${ALLOWED_INTERVALS.join('、')}`)
  }
  const hours = spanMs / 3_600_000
  if (hours <= 6) return '15m'
  if (hours <= 48) return '1h'
  return '1d'
}

/**
 * 校验并返回历史查询使用的聚合口径。
 * @param raw 原始聚合口径参数
 */
function resolveAggregate(raw: unknown): CollectAggregate {
  if (raw === undefined || raw === null || raw === '') return 'avg'
  if (
    typeof raw === 'string' &&
    COLLECT_AGGREGATES.some((one) => one === raw)
  ) {
    return COLLECT_AGGREGATES.find((one) => one === raw) ?? 'avg'
  }
  throw new Error(`不支持的聚合方式，可选：${COLLECT_AGGREGATES.join('、')}`)
}

/**
 * 统计分桶序列的有效数、缺失数、零值数及极值汇总。
 * @param buckets 单个点位的历史分桶列表
 */
export function summarizeBuckets(
  buckets: readonly CollectHistoryBucket[],
): HistorySeriesSummary {
  let validCount = 0
  let missingCount = 0
  let zeroCount = 0
  let sum = 0
  let nonzeroSum = 0
  let nonzeroCount = 0
  let min: number | null = null
  let minTs: string | null = null
  let max: number | null = null
  let maxTs: string | null = null

  for (const item of buckets) {
    if (item.value === null || !Number.isFinite(item.value)) {
      missingCount += 1
      continue
    }
    validCount += 1
    sum += item.value
    if (item.value === 0) {
      zeroCount += 1
    } else {
      nonzeroSum += item.value
      nonzeroCount += 1
    }
    if (min === null || item.value < min) {
      min = item.value
      minTs = item.bucket_start
    }
    if (max === null || item.value > max) {
      max = item.value
      maxTs = item.bucket_start
    }
  }

  return {
    valid_count: validCount,
    missing_count: missingCount,
    zero_count: zeroCount,
    sum: validCount > 0 ? roundStat(sum) : null,
    avg: validCount > 0 ? roundStat(sum / validCount) : null,
    nonzero_avg: nonzeroCount > 0 ? roundStat(nonzeroSum / nonzeroCount) : null,
    min: min === null ? null : roundStat(min),
    min_ts: minTs,
    max: max === null ? null : roundStat(max),
    max_ts: maxTs,
  }
}

/**
 * 组装单条点位序列的摘要与截断后的分桶明细。
 * @param point 已解析的点位基础信息
 * @param rows 该点位对应的原始历史分桶列表
 */
function packSeries(
  point: LivePoint,
  rows: readonly CollectHistoryBucket[],
): HistorySeriesReceipt {
  const sorted = [...rows].sort((left, right) =>
    left.bucket_start.localeCompare(right.bucket_start),
  )
  const kept = sorted.slice(-MAX_BUCKETS_PER_SERIES)
  return {
    node_key: point.node_key,
    name: point.name,
    source_name: point.source_name,
    unit: point.unit,
    summary: summarizeBuckets(sorted),
    buckets: kept.map((one) => ({
      ts: one.bucket_start,
      value: one.value === null ? null : roundStat(one.value),
      samples: one.sample_count,
    })),
    omitted_buckets: Math.max(0, sorted.length - kept.length),
  }
}

/**
 * 执行只读历史点位分桶查询并返回序列化回执。
 * @param call 客户端工具调用载荷
 * @param signal 可选的请求取消信号
 */
export async function runHistoryTool(
  call: AssistantToolCall,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  if (call.name !== QUERY_HISTORY) {
    throw new Error('不支持这个历史点位工具')
  }
  const keys = parseNodeKeys(call.arguments.node_keys)
  const { fromMs, toMs } = parseTimeBounds(call.arguments)
  const interval = resolveInterval(call.arguments.interval, toMs - fromMs)
  const aggregate = resolveAggregate(call.arguments.aggregate)

  const resolved: LivePoint[] = []
  for (const key of keys) {
    resolved.push(
      await resolveLivePoint(key, signal, { requireEnabled: false }),
    )
    signal?.throwIfAborted()
  }

  let response
  try {
    response = await fetchPointAggregate(
      {
        nodeKeys: resolved.map((one) => one.node_key),
        fromMs,
        toMs,
        interval,
        aggregate,
      },
      signal,
    )
  } catch (error) {
    if (
      error instanceof BizError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 403 &&
      error.status !== 404
    ) {
      throw new Error(
        `历史查询参数无效（${error.message}），请修正时间区间、分桶粒度或点位身份后重调；${KB_FALLBACK_HINT}`,
      )
    }
    rethrowCollectError(error, '查询点位历史数据')
  }
  signal?.throwIfAborted()

  const grouped = new Map<string, CollectHistoryBucket[]>()
  for (const bucket of response.items) {
    const list = grouped.get(bucket.node_key) ?? []
    list.push(bucket)
    grouped.set(bucket.node_key, list)
  }

  const series = resolved.map((point) =>
    packSeries(point, grouped.get(point.node_key) ?? []),
  )
  const hasAnyValid = series.some((one) => one.summary.valid_count > 0)

  const receipt: HistoryQueryReceipt = {
    kind: 'collect.history.v1',
    range_start: new Date(fromMs).toISOString(),
    range_end: new Date(toMs).toISOString(),
    interval: response.interval,
    aggregate: response.aggregate,
    timezone: response.timezone,
    is_truncated: response.is_truncated,
    series,
    ...(hasAnyValid ? {} : { note: EMPTY_HISTORY_NOTE }),
  }
  return JSON.stringify(receipt)
}
