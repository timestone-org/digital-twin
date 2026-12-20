/** @fileoverview 大屏发布态与匿名公开视图契约。 */
import type { DashboardNodeView } from './dashboard'

/** 大屏公开发布状态与访问令牌。 */
export interface DashboardPublication {
  dashboardId: string
  isPublic: boolean
  /** 未公开时为 null。 */
  publicToken: string | null
}

/** 匿名公开访问的大屏渲染载荷，不包含内部标识与版本字段。 */
export interface PublicDashboardPayload {
  name: string
  description: string | null
  designWidth: number
  designHeight: number
  schemaVersion: number
  themeJson: Record<string, unknown>
  chromeJson: Record<string, unknown>
  /** 大屏文档最新修改时刻，用于离线快照展示时间基准。 */
  updatedAt: string
  /** 扁平节点列表，通过 parentId 表示父子层级。 */
  nodes: DashboardNodeView[]
}
