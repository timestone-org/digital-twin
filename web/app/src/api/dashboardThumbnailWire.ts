/** @fileoverview 大屏缩略图接口数据的传输形状定义及领域对象映射函数。 */
import type { DashboardThumbnail } from '@dt/contracts'

/** 大屏缩略图传输对象结构。 */
export interface DashboardThumbnailWire {
  dashboard_id: string
  data: string
  updated_at: string
}

/**
 * 将缩略图传输对象映射为领域对象。
 * @param wire 缩略图传输对象
 */
export function toThumbnail(wire: DashboardThumbnailWire): DashboardThumbnail {
  return {
    dashboardId: wire.dashboard_id,
    data: wire.data,
    updatedAt: wire.updated_at,
  }
}
