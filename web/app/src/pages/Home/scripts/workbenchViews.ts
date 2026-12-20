/** @fileoverview 弹窗所需的项目分组、导入目标与重名判定辅助函数。 */
import type { DashboardSummary } from '@/api/dashboardWire'

/**
 * 按项目标识对大屏列表进行分组。
 * @param items 待分组的大屏列表
 */
export function groupByProject(
  items: readonly DashboardSummary[],
): Record<string, DashboardSummary[]> {
  const grouped: Record<string, DashboardSummary[]> = {}
  for (const item of items) (grouped[item.projectId] ??= []).push(item)
  return grouped
}

/**
 * 将大屏列表转换为可覆盖的导入目标选项。
 * @param items 候选大屏列表
 */
export function toImportTargets(
  items: readonly DashboardSummary[],
): { id: string; name: string }[] {
  return items.map((item) => ({ id: item.id, name: item.name }))
}

/**
 * 判断给定名称是否与现有大屏重名。
 * @param items 已有大屏列表
 * @param name 待检查的大屏名称
 */
export function hasNameClash(
  items: readonly DashboardSummary[],
  name: string | undefined,
): boolean {
  const trimmed = name?.trim()
  if (trimmed === undefined || trimmed === '') return false
  return items.some((item) => item.name.trim() === trimmed)
}
