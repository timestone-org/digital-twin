/** @fileoverview 为离线绑定读取当前部署的采集点位目录。 */
import type { Page } from '@dt/contracts'

import { listPoints, listSources } from '@/api/collect'

import type { OfflineBindingPoint } from './offlineBindingTypes'

const PAGE_SIZE = 100

/** 翻完管理列表，拒绝有重复或在翻页期间发生数量变化的目录。 */
async function listAll<T extends { id: string }>(
  fetchPage: (page: number) => Promise<Page<T>>,
  signal: AbortSignal,
): Promise<T[]> {
  const first = await fetchPage(1)
  const items = [...first.items]
  for (let page = 2; items.length < first.total; page += 1) {
    signal.throwIfAborted()
    const result = await fetchPage(page)
    if (result.total !== first.total || result.items.length === 0) {
      throw new Error('采集目录在读取期间发生变化，请重新操作')
    }
    items.push(...result.items)
  }
  if (new Set(items.map((item) => item.id)).size !== first.total) {
    throw new Error('采集目录在读取期间发生变化，请重新操作')
  }
  return items
}

/** 读取数据源和点位，导出时仅使用配对需要的目录字段。 */
export async function loadOfflineBindingCatalog(
  signal: AbortSignal,
): Promise<OfflineBindingPoint[]> {
  const [sources, points] = await Promise.all([
    listAll((page) => listSources({ page, size: PAGE_SIZE }, signal), signal),
    listAll((page) => listPoints({ page, size: PAGE_SIZE }, signal), signal),
  ])
  const byId = new Map(sources.map((source) => [source.id, source]))
  return points.map((point) => {
    const source = byId.get(point.source_id)
    if (source === undefined) {
      throw new Error('采集目录在读取期间发生变化，请重新操作')
    }
    return {
      sourceCode: source.code,
      sourceName: source.name,
      pointCode: point.code,
      name: point.name,
      description: point.description ?? null,
      unit: point.unit,
      dataType: point.data_type,
      archiveEnabled: point.archive_enabled,
      nodeKey: point.node_key,
    }
  })
}
