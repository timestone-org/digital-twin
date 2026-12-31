/** @fileoverview 采集点位匹配搜索与完整配置解析接口。 */
import type {
  CollectPoint,
  PointMatchOut,
  PointMatchesOut,
} from '@dt/contracts'
import { AI_ENABLED, PLATFORM_BASE_URL } from '@/config/app'
import { BizError, requestData } from './client'
import { listPoints } from './collect'

/**
 * 搜索匹配的采集点位候选列表。
 * @param query 搜索关键词
 * @param sourceId 可选数据源标识筛选
 * @param signal 请求取消信号
 * @param limit 返回数量上限
 */
export function searchCollectPoints(
  query: string,
  sourceId?: string,
  signal?: AbortSignal,
  limit = 6,
): Promise<PointMatchesOut> {
  return requestData<PointMatchesOut>('/collect-point-matches', {
    baseUrl: PLATFORM_BASE_URL,
    query: {
      q: query,
      source_id: sourceId,
      limit,
      ...(AI_ENABLED ? {} : { semantic: false }),
    },
    signal,
  })
}

/**
 * 根据匹配候选标识解析对应的完整点位配置。
 * @param match 点位匹配候选信息
 * @param signal 请求取消信号
 */
export async function resolveCollectPoint(
  match: Pick<PointMatchOut, 'id' | 'source_id' | 'code' | 'node_key'>,
  signal: AbortSignal,
): Promise<CollectPoint> {
  let page = 1
  while (true) {
    signal.throwIfAborted()
    const result = await listPoints(
      { sourceId: match.source_id, q: match.code, page, size: 200 },
      signal,
    )
    signal.throwIfAborted()
    const point = result.items.find(
      (one) => one.id === match.id && one.node_key === match.node_key,
    )
    if (point) return point
    if (result.items.length === 0 || page * result.size >= result.total) break
    page += 1
  }
  throw new BizError(41102, '点位已不存在，请重新搜索', 404, '')
}
