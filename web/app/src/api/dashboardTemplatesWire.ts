/** @fileoverview 大屏模板库接口数据的传输形状定义及领域对象映射函数。 */
import type {
  DashboardTemplateDetail,
  DashboardTemplateSummary,
} from '@dt/contracts'

import { parseExportPackage } from './dashboardTransferWire'

/** 模板列表条目传输对象结构。 */
export interface DashboardTemplateSummaryWire {
  id: string
  name: string
  description: string | null
  category: string | null
  thumbnail: string | null
  source_project_id: string | null
  created_at: string
  updated_at: string
}

/** 模板详情传输对象结构。 */
export interface DashboardTemplateDetailWire extends DashboardTemplateSummaryWire {
  payload: unknown
}

/**
 * 将模板列表项传输对象映射为摘要对象。
 * @param wire 模板列表项传输对象
 */
export function toTemplateSummary(
  wire: DashboardTemplateSummaryWire,
): DashboardTemplateSummary {
  return {
    id: wire.id,
    name: wire.name,
    description: wire.description,
    category: wire.category,
    thumbnail: wire.thumbnail,
    sourceProjectId: wire.source_project_id,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
  }
}

/**
 * 将模板详情传输对象映射为详情对象。
 * @param wire 模板详情传输对象
 */
export function toTemplateDetail(
  wire: DashboardTemplateDetailWire,
): DashboardTemplateDetail {
  return {
    ...toTemplateSummary(wire),
    payload: parseExportPackage(wire.payload),
  }
}
