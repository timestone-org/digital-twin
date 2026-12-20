/** @fileoverview `dashboard-ref` 配置控件的大屏候选列表加载与按项目缓存管理。 */
import { listDashboards } from '@/api/dashboard'
import type { DashboardSummary } from '@/api/dashboardWire'

const PAGE_SIZE = 100 // 单次拉取的大屏数量上限

const cache = new Map<string, Promise<DashboardSummary[]>>()

/**
 * 获取指定项目下的大屏列表，失败时不保留缓存。
 * @param projectId 项目标识
 */
export function loadProjectDashboards(
  projectId: string,
): Promise<DashboardSummary[]> {
  const hit = cache.get(projectId)
  if (hit !== undefined) return hit
  const pending = listDashboards({ projectId, page: 1, size: PAGE_SIZE })
    .then((page) => page.items)
    .catch((caught: unknown) => {
      cache.delete(projectId)
      throw caught
    })
  cache.set(projectId, pending)
  return pending
}

/** 清空全部项目的大屏列表缓存。 */
export function resetProjectDashboards(): void {
  cache.clear()
}
