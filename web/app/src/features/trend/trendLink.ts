/** @fileoverview 台账和采集点位进入趋势分析的站内深链。 */
import {
  COLLECT_AGGREGATES,
  type CollectAggregate,
  type CollectPoint,
} from '@dt/contracts'
import type { PointAggregateQuery } from '@/api/pointHistories'
import { resolveTrendBucket } from './trendBucket'
import {
  TREND_RANGE_CUSTOM,
  resolveTrendRange,
  toIsoWindow,
  type TrendRangeValue,
} from './trendRange'

/** 趋势分析页的两个数据源。 */
export const TREND_SOURCES = ['point', 'dataset'] as const
export type TrendSource = (typeof TREND_SOURCES)[number]

/** query 的键名。改这里就是两端一起改。 */
const KEY_SOURCE = 'source'
const KEY_TABLE_ID = 'tableId'

/** 趋势分析页的站内路径。 */
export const TREND_PATH = '/trend'

/** 跳转目标：一段可直接喂给 RouterLink 的 `to`。 */
export interface TrendLocation {
  path: string
  query: Record<string, string>
}

/**
 * 台账详情的「在趋势分析页打开」跳过去的地址。
 * @param tableId 要预选的台账 id
 */
export function datasetTrendTo(tableId: string): TrendLocation {
  return {
    path: TREND_PATH,
    query: { [KEY_SOURCE]: 'dataset', [KEY_TABLE_ID]: tableId },
  }
}

export interface PointTrendLink {
  identity: Pick<CollectPoint, 'id' | 'source_id' | 'code' | 'node_key'>
  range: TrendRangeValue
  aggregate: CollectAggregate
  interval: string
}

/** 固定详情实际查询的窗口，点位名称和可改的寻址串由接收页重新读取。 */
export function pointTrendTo(
  point: CollectPoint,
  query: PointAggregateQuery,
): TrendLocation {
  const { since, until } = toIsoWindow(query)
  return {
    path: TREND_PATH,
    query: {
      source: 'point',
      pointId: point.id,
      nodeKey: point.node_key,
      from: since,
      to: until,
      interval: query.interval,
      aggregate: query.aggregate,
    },
  }
}

function pointIdentity(
  pointId: unknown,
  nodeKey: unknown,
): PointTrendLink['identity'] | null {
  if (
    typeof pointId !== 'string' ||
    !pointId.trim() ||
    typeof nodeKey !== 'string'
  )
    return null
  const [sourceId, code, extra] = nodeKey.split(':')
  if (!sourceId || !code || extra !== undefined) return null
  return { id: pointId, source_id: sourceId, code, node_key: nodeKey }
}

function readPoint(query: Record<string, unknown>): PointTrendLink | null {
  const { from, to, aggregate, interval } = query
  const identity = pointIdentity(query.pointId, query.nodeKey)
  if (!identity || typeof from !== 'string' || typeof to !== 'string')
    return null
  const range = { preset: TREND_RANGE_CUSTOM, from, to }
  const { window } = resolveTrendRange(range)
  const selected = COLLECT_AGGREGATES.find((value) => value === aggregate)
  if (!window || !selected || typeof interval !== 'string') return null
  return {
    identity,
    range,
    aggregate: selected,
    interval: resolveTrendBucket(window.toMs - window.fromMs, interval).value,
  }
}

/** 从地址里读出来的预选。 */
export interface TrendDeepLink {
  source: TrendSource
  /** 没带、带空串或带了重复键（`?tableId=a&tableId=b`）时为 null。 */
  tableId: string | null
  point?: PointTrendLink
  pointError?: string
}

/**
 * 解析进来的 `route.query`。
 * ⚠ 不认识的 source 回落到点位源而不是空白页；tableId 是数组或空串时当没传，
 * 让用户自己选——静默选中第一张表会让人以为看的是自己点进来的那一张。
 * @param query 路由上的 query
 */
export function readTrendDeepLink(
  query: Record<string, unknown>,
): TrendDeepLink {
  const rawSource = query[KEY_SOURCE]
  const source: TrendSource = rawSource === 'dataset' ? 'dataset' : 'point'
  const rawId = query[KEY_TABLE_ID]
  const tableId = typeof rawId === 'string' && rawId !== '' ? rawId : null
  if (rawSource === 'point' && ('pointId' in query || 'nodeKey' in query)) {
    const point = readPoint(query)
    return point
      ? { source, tableId, point }
      : {
          source,
          tableId,
          pointError:
            '点位比较链接不完整或查询条件无效，请从点位详情重新打开。',
        }
  }
  return { source, tableId }
}
