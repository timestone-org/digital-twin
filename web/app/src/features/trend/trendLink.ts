/** @fileoverview 台账与采集点位跳转趋势分析页的站内深链构造与解析工具。 */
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

export const TREND_SOURCES = ['point', 'dataset'] as const // 趋势分析支持的数据源
/** 趋势分析数据源类型。 */
export type TrendSource = (typeof TREND_SOURCES)[number]

const KEY_SOURCE = 'source' // 数据源查询参数键名
const KEY_TABLE_ID = 'tableId' // 台账 ID 查询参数键名

export const TREND_PATH = '/trend' // 趋势分析页路由路径

/** 趋势分析页路由跳转目标。 */
export interface TrendLocation {
  path: string
  query: Record<string, string>
}

/**
 * 构造台账跳转趋势分析页的路由目标。
 * @param tableId 预选台账 ID
 */
export function datasetTrendTo(tableId: string): TrendLocation {
  return {
    path: TREND_PATH,
    query: { [KEY_SOURCE]: 'dataset', [KEY_TABLE_ID]: tableId },
  }
}

/** 解析后的点位趋势深链参数。 */
export interface PointTrendLink {
  identity: Pick<CollectPoint, 'id' | 'source_id' | 'code' | 'node_key'>
  range: TrendRangeValue
  aggregate: CollectAggregate
  interval: string
}

/**
 * 构造采集点位按当前查询条件跳转趋势分析页的路由目标。
 * @param point 目标采集点位
 * @param query 当前点位聚合查询条件
 */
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

/**
 * 校验并提取点位标识信息。
 * @param pointId 点位 ID
 * @param nodeKey 点位节点键
 */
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

/**
 * 从查询参数中解析点位趋势深链信息。
 * @param query 路由查询参数
 */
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

/** 解析后的趋势分析页深链预选信息。 */
export interface TrendDeepLink {
  source: TrendSource
  /** 缺失、空串或非单值时为 null。 */
  tableId: string | null
  point?: PointTrendLink
  pointError?: string
}

/**
 * 解析进入趋势分析页的路由查询参数。
 * @param query 路由查询参数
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
