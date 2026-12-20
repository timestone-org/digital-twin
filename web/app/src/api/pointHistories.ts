/** @fileoverview 点位历史数据查询接口，支持逐条原始历史读数、最新归档与多点位分桶聚合。 */
import type {
  CollectHistoryAggregate,
  CursorPage,
  HistoryPoint,
  HistoryQuery,
  HistoryResult,
  HistoryTimeRange,
} from '@dt/contracts'
import { DataSourceError } from '@dt/datasources'

import { PLATFORM_BASE_URL } from '@/config/app'
import { calendarDayStart } from '@/utils/calendarDay'
import { request, requestData, type RequestOptions } from './client'

const PAGE_LIMIT = 200 // 单次分页查询的条数上限
const DEFAULT_MAX_POINTS = 1000 // 未指定上限时的默认最多点数
const DEFAULT_WINDOW_MS = 60 * 60 * 1000 // 未指定时间范围时的默认回溯窗口（毫秒）

/** 单条历史读数的线上数据结构。 */
export interface HistoryPointWire {
  node_key: string
  ts: string
  value: unknown
  quality: 'good' | 'uncertain' | 'bad'
}

/**
 * 为请求选项补充平台服务基础地址。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 按稳定点位标识获取最近保留的原始归档读数。
 * @param nodeKey 点位标识
 * @param signal 请求取消信号
 */
export function fetchLatestPointArchive(
  nodeKey: string,
  signal: AbortSignal,
): Promise<HistoryPointWire | null> {
  return request<HistoryPointWire>(
    '/point-histories/latest',
    onPlatform({ signal, query: { node_key: nodeKey } }),
  )
}

/**
 * 解析相对时间窗口文本为毫秒数，无法识别时返回 null。
 * @param lastWindow 相对时间窗口原文
 */
function parseWindowMs(lastWindow: string): number | null {
  const matched = /^(\d{1,4})(s|m|h|d)$/.exec(lastWindow)
  if (matched === null) return null
  const amount = Number(matched[1])
  const unit = matched[2]
  const scale =
    unit === 's'
      ? 1000
      : unit === 'm'
        ? 60_000
        : unit === 'h'
          ? 3_600_000
          : 86_400_000
  return amount * scale
}

/**
 * 将相对时间窗口解析为毫秒数，无法识别时回落至一小时。
 * @param lastWindow 相对时间窗口原文
 */
export function windowToMs(lastWindow: string | undefined): number {
  if (lastWindow === 'today') return 86_400_000
  return parseWindowMs(lastWindow ?? '') ?? DEFAULT_WINDOW_MS
}

/**
 * 严格解析必填相对时间窗口，缺省回落至默认窗口，格式非法时抛出异常。
 * @param lastWindow 相对时间窗口原文
 */
function requiredWindowMs(lastWindow: string | undefined): number {
  const text = lastWindow ?? ''
  if (text === '') return DEFAULT_WINDOW_MS
  const found = parseWindowMs(text)
  if (found !== null) return found
  throw new DataSourceError(
    'invalid-query',
    `相对时间窗口「${text}」格式无效。请使用 30s、15m、2h 或 7d 等格式。`,
  )
}

/**
 * 将查询范围口径解析为具体的起止时间戳，非法相对窗口将抛出错误。
 * @param range 历史查询范围口径
 * @param nowMs 当前时刻毫秒时间戳
 * @param timezone 计算自然日时使用的 IANA 时区
 */
export function resolveWindow(
  range: HistoryTimeRange,
  nowMs: number,
  timezone?: string,
): { fromMs: number; toMs: number } {
  const toMs = range.toMs ?? nowMs
  const fromMs =
    range.fromMs ??
    (range.lastWindow === 'today'
      ? calendarDayStart(toMs, timezone)
      : toMs - requiredWindowMs(range.lastWindow))
  return { fromMs: Math.min(fromMs, toMs), toMs }
}

/**
 * 分页拉取单个点位在指定窗口内的原始历史读数，点数触顶时如实标记截断状态。
 * @param query 点位标识与时间范围查询条件
 * @param nowMs 当前时刻毫秒时间戳
 */
export async function fetchPointHistory(
  query: HistoryQuery,
  nowMs = Date.now(),
): Promise<HistoryResult> {
  const { fromMs, toMs } = resolveWindow(query.range, nowMs)
  const maxPoints = query.range.limit ?? DEFAULT_MAX_POINTS
  const points: HistoryPoint[] = []
  let after: string | undefined
  let hasMore = true

  while (hasMore && points.length < maxPoints) {
    const page = await requestData<CursorPage<HistoryPointWire>>(
      '/point-histories',
      onPlatform({
        query: {
          node_keys: query.nodeKey,
          range_start: new Date(fromMs).toISOString(),
          range_end: new Date(toMs).toISOString(),
          limit: Math.min(PAGE_LIMIT, maxPoints - points.length),
          after,
        },
      }),
    )
    for (const item of page.items) {
      points.push({ t: Date.parse(item.ts), v: item.value })
    }
    hasMore = page.has_more
    after = page.next ?? undefined
    if (after === undefined) break
  }

  return {
    points,
    isTruncated: hasMore && points.length >= maxPoints,
    isStale: false,
  }
}

/** 点位分桶聚合查询参数。 */
export interface PointAggregateQuery {
  timezone?: string
  nodeKeys: readonly string[] // 待聚合的点位标识集合
  fromMs: number
  toMs: number
  interval: string // 聚合桶宽规格
  aggregate: string
}

/**
 * 批量查询多个点位在指定时间窗口内的分桶聚合结果。
 * @param query 点位、时间窗口、桶宽与聚合档位
 * @param signal 请求取消信号
 */
export async function fetchPointAggregate(
  query: PointAggregateQuery,
  signal?: AbortSignal,
): Promise<CollectHistoryAggregate> {
  return await requestData<CollectHistoryAggregate>(
    '/point-histories:aggregate',
    onPlatform({
      method: 'POST',
      body: {
        node_keys: [...query.nodeKeys],
        range_start: new Date(query.fromMs).toISOString(),
        range_end: new Date(query.toMs).toISOString(),
        interval: query.interval,
        aggregate: query.aggregate,
        ...(query.timezone === undefined ? {} : { timezone: query.timezone }),
      },
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}
