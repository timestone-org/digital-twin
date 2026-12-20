/** @fileoverview 空间总览数据的纯函数整理：按房间归组并生成截断提示。 */

import type { AcUnit, Page, Room } from '@dt/contracts'

/** 房间与空调列表的分页结果集合。 */
export interface BoardPages {
  rooms: Page<Room>
  units: Page<AcUnit>
}

/**
 * 生成房间或空调未取全时的提示文案，已取全时返回 null。
 * @param pages 房间与空调各自的分页数据
 */
export function describePartial(pages: BoardPages): string | null {
  const missing: string[] = []
  if (pages.rooms.total > pages.rooms.items.length) {
    missing.push(`房间 ${pages.rooms.items.length}/${pages.rooms.total}`)
  }
  if (pages.units.total > pages.units.items.length) {
    missing.push(`空调 ${pages.units.items.length}/${pages.units.total}`)
  }
  if (missing.length === 0) return null
  return `本车间的数据超出单次取回上限，只画出了 ${missing.join('、')}。`
}

/**
 * 按房间 ID 将空调归组。
 * @param items 当前车间下的全部空调
 */
export function groupByRoom(items: readonly AcUnit[]): Map<string, AcUnit[]> {
  const grouped = new Map<string, AcUnit[]>()
  for (const unit of items) {
    grouped.set(unit.room.id, [...(grouped.get(unit.room.id) ?? []), unit])
  }
  return grouped
}
