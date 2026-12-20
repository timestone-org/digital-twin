/** @fileoverview 房间侧边栏纯逻辑：筛选可展示房间、按车间分组排序及确定默认选中房间。 */

import type { AcModel, Room } from '@dt/contracts'

import { isModelBusy } from '@/features/hvac/modelView'

export const ROOM_FILTER_MIN = 8 // 显示房间筛选框的最少房间数

/** 侧边栏单个房间展示项。 */
export interface RoomEntry {
  id: string
  name: string
  workshopId: string
  workshopName: string
  acUnitCount: number
  modelCount: number
  isTraining: boolean
}

/** 按车间聚合的房间分组。 */
export interface WorkshopGroup {
  id: string
  name: string
  rooms: RoomEntry[]
}

/** 房间列表构建结果。 */
export interface RoomListing {
  entries: RoomEntry[]
  hiddenCount: number
}

/**
 * 构建侧边栏可展示房间列表并按车间与房间名升序排列。
 * @param rooms 全量房间列表
 * @param models 全量模型列表
 * @param includeEmpty 是否保留暂无机组且无模型的房间
 */
export function buildRoomListing(
  rooms: readonly Room[],
  models: readonly AcModel[],
  includeEmpty = false,
): RoomListing {
  const counts = new Map<string, number>()
  const training = new Set<string>()
  for (const model of models) {
    counts.set(model.room.id, (counts.get(model.room.id) ?? 0) + 1)
    if (isModelBusy(model)) training.add(model.room.id)
  }
  const entries = rooms
    .filter(
      (room) =>
        includeEmpty ||
        room.ac_unit_count > 0 ||
        (counts.get(room.id) ?? 0) > 0,
    )
    .map((room) => ({
      id: room.id,
      name: room.name,
      workshopId: room.workshop.id,
      workshopName: room.workshop.name,
      acUnitCount: room.ac_unit_count,
      modelCount: counts.get(room.id) ?? 0,
      isTraining: training.has(room.id),
    }))
    .sort(byWorkshopThenName)
  return { entries, hiddenCount: rooms.length - entries.length }
}

/**
 * 按车间名和房间名升序比较两条房间展示项。
 * @param left 左侧房间项
 * @param right 右侧房间项
 */
function byWorkshopThenName(left: RoomEntry, right: RoomEntry): number {
  const workshop = left.workshopName.localeCompare(right.workshopName, 'zh-CN')
  return workshop === 0
    ? left.name.localeCompare(right.name, 'zh-CN')
    : workshop
}

/**
 * 将已排序的房间展示项按车间聚合为分组列表。
 * @param entries 已排序的房间展示项
 */
export function groupByWorkshop(
  entries: readonly RoomEntry[],
): WorkshopGroup[] {
  const groups: WorkshopGroup[] = []
  for (const entry of entries) {
    const last = groups.at(-1)
    if (last !== undefined && last.id === entry.workshopId) {
      last.rooms.push(entry)
      continue
    }
    groups.push({
      id: entry.workshopId,
      name: entry.workshopName,
      rooms: [entry],
    })
  }
  return groups
}

/**
 * 按房间名或车间名关键词过滤房间列表。
 * @param entries 房间展示项列表
 * @param keyword 搜索关键词
 */
export function filterRooms(
  entries: readonly RoomEntry[],
  keyword: string,
): RoomEntry[] {
  const needle = keyword.trim().toLowerCase()
  if (needle === '') return [...entries]
  return entries.filter(
    (entry) =>
      entry.name.toLowerCase().includes(needle) ||
      entry.workshopName.toLowerCase().includes(needle),
  )
}

/**
 * 解析当前应选中的房间标识。
 * @param entries 可选房间展示项列表
 * @param wanted 期望选中的房间标识
 */
export function resolveRoomId(
  entries: readonly RoomEntry[],
  wanted: string,
): string {
  if (entries.some((entry) => entry.id === wanted)) return wanted
  const withModels = entries.find((entry) => entry.modelCount > 0)
  return withModels?.id ?? entries[0]?.id ?? ''
}
