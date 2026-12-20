/** @fileoverview 整屏模板摘要与详情契约。 */
import type { DashboardExportPayload } from './transfer'

/** 整屏模板列表摘要，不包含完整导出载荷。 */
export interface DashboardTemplateSummary {
  id: string
  name: string
  description: string | null
  category: string | null
  /** 模板创建时保存的缩略图 data URL。 */
  thumbnail: string | null
  /** 来源项目 ID，来源项目删除后可能不再存在。 */
  sourceProjectId: string | null
  createdAt: string
  updatedAt: string
}

/** 包含完整导出载荷的整屏模板详情。 */
export interface DashboardTemplateDetail extends DashboardTemplateSummary {
  payload: DashboardExportPayload
}
