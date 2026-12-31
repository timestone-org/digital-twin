/** @fileoverview 分页拉取指定数据源下的全部点位列表。 */
import type { CollectPoint } from '@dt/contracts'

import * as collect from '@/api/collect'

const PAGE_SIZE = 100 // 单页拉取条数上限

/**
 * 按页拉取数据源下的全部点位，并在取消信号触发时停止后续请求。
 * @param sourceId 数据源标识
 * @param signal 请求中止信号
 */
export async function listAllPoints(
  sourceId: string,
  signal?: AbortSignal,
): Promise<CollectPoint[]> {
  const all: CollectPoint[] = []
  for (let page = 1; signal?.aborted !== true; page += 1) {
    const chunk = await collect.listPoints(
      { sourceId, page, size: PAGE_SIZE },
      signal,
    )
    all.push(...chunk.items)
    if (chunk.items.length === 0 || all.length >= chunk.total) break
  }
  return all
}
