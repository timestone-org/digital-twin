/** @fileoverview 大屏缩略图契约。 */

/** 单张大屏的缩略图数据。 */
export interface DashboardThumbnail {
  dashboardId: string
  /** 缩略图 data URL。 */
  data: string
  updatedAt: string
}
