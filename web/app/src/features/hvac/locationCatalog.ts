/** @fileoverview 按页读取房间和空调选项目录。 */
import type { AcUnit, Page, Room } from '@dt/contracts'

import { listAcUnits, listRooms, type PageQuery } from '@/api/hvac'

const PAGE_SIZE = 200 // 单页读取上限

/**
 * 循环分页读取全部选项并按标识去重。
 * @param read 单页读取函数
 * @param signal 请求取消信号
 */
async function allOptions<T extends { id: string }>(
  read: (query: PageQuery) => Promise<Page<T>>,
  signal: AbortSignal,
): Promise<T[]> {
  const items = new Map<string, T>()
  for (let page = 1; ; page += 1) {
    signal.throwIfAborted()
    const found = await read({ page, size: PAGE_SIZE })
    for (const item of found.items) items.set(item.id, item)
    if (page * found.size >= found.total || found.items.length === 0) break
  }
  return [...items.values()]
}

/**
 * 分页获取房间选项。
 * @param signal 界面切换时取消剩余分页请求
 * @param workshopId 留空时读取所有车间
 */
export function listCatalogRooms(
  signal: AbortSignal,
  workshopId?: string,
): Promise<Room[]> {
  return allOptions(
    (query) =>
      listRooms(
        workshopId ? { ...query, workshop_id: workshopId } : query,
        signal,
      ),
    signal,
  )
}

/**
 * 获取指定房间内的机组选项。
 * @param roomId 房间标识
 * @param signal 请求取消信号
 */
export function listRoomUnits(
  roomId: string,
  signal: AbortSignal,
): Promise<AcUnit[]> {
  return allOptions(
    (query) => listAcUnits({ ...query, room_id: roomId }, signal),
    signal,
  )
}
