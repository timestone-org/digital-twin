/**
 * @fileoverview 台账列表页的关键字筛选与保留期展示文案工具。
 */

import type { DatasetTableSummary } from '@dt/contracts'

/**
 * 判断台账是否匹配搜索关键字。
 * @param table 待匹配的台账摘要
 * @param keyword 搜索关键字
 */
export function matchesKeyword(
  table: DatasetTableSummary,
  keyword: string,
): boolean {
  const needle = keyword.trim().toLowerCase()
  if (needle === '') return true
  return (
    table.name.toLowerCase().includes(needle) ||
    table.code.toLowerCase().includes(needle)
  )
}

/**
 * 格式化台账保留期展示文案。
 * @param retentionDays 保留天数，为 null 时表示永久保留
 */
export function retentionLabel(retentionDays: number | null): string {
  return retentionDays === null ? '永久' : `${retentionDays} 天`
}
