/** @fileoverview 大屏模板库接口封装，提供模板列表、创建、详情、删除及实例化能力。 */
import type {
  DashboardImportResult,
  DashboardTemplateDetail,
  DashboardTemplateSummary,
  Page,
} from '@dt/contracts'

import { request, requestData } from './client'
import { idempotent, onPlatform } from './dashboard'
import type {
  DashboardTemplateDetailWire,
  DashboardTemplateSummaryWire,
} from './dashboardTemplatesWire'
import { toTemplateDetail, toTemplateSummary } from './dashboardTemplatesWire'
import type { DashboardImportWire } from './dashboardTransferWire'
import { toImportResult } from './dashboardTransferWire'
import { newIdempotencyKey } from './idempotency'

export const TEMPLATE_NOT_FOUND_CODE = 41015 // 模板不存在错误码

/** 模板列表查询参数。 */
export interface DashboardTemplateListQuery {
  category?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

/** 创建大屏模板的请求参数。 */
export interface DashboardTemplateCreateInput {
  sourceDashboardId: string
  name: string
  category?: string | undefined
  description?: string | undefined
}

/** 模板实例化请求参数。 */
export interface DashboardTemplateInstantiateInput {
  interactionNodeMap?: Record<string, string> | undefined
  targetProjectId: string
  /** 新大屏名称，缺省时使用模板名称。 */
  name?: string | undefined
}

/**
 * 分页查询大屏模板列表摘要。
 * @param query 分类与分页参数
 */
export async function listDashboardTemplates(
  query: DashboardTemplateListQuery = {},
): Promise<Page<DashboardTemplateSummary>> {
  const page = await requestData<Page<DashboardTemplateSummaryWire>>(
    '/dashboard-templates',
    onPlatform({
      query: { category: query.category, page: query.page, size: query.size },
    }),
  )
  return { ...page, items: page.items.map(toTemplateSummary) }
}

/**
 * 从现有大屏另存为新模板。
 * @param input 源大屏与模板元数据
 * @param key 幂等键
 */
export async function createDashboardTemplate(
  input: DashboardTemplateCreateInput,
  key: string = newIdempotencyKey(),
): Promise<DashboardTemplateDetail> {
  const wire = await requestData<DashboardTemplateDetailWire>(
    '/dashboard-templates',
    onPlatform({
      method: 'POST',
      body: {
        source_dashboard_id: input.sourceDashboardId,
        name: input.name,
        category: input.category ?? null,
        description: input.description ?? null,
      },
      headers: idempotent(key),
    }),
  )
  return toTemplateDetail(wire)
}

/**
 * 获取指定大屏模板详情。
 * @param templateId 模板标识
 * @param signal 请求取消信号
 */
export async function getDashboardTemplate(
  templateId: string,
  signal?: AbortSignal,
): Promise<DashboardTemplateDetail> {
  const wire = await requestData<DashboardTemplateDetailWire>(
    `/dashboard-templates/${templateId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
  return toTemplateDetail(wire)
}

/**
 * 删除指定大屏模板。
 * @param templateId 模板标识
 */
export async function deleteDashboardTemplate(
  templateId: string,
): Promise<void> {
  await request<null>(
    `/dashboard-templates/${templateId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 将指定模板实例化为目标项目下的新大屏。
 * @param templateId 模板标识
 * @param input 目标项目、名称及节点映射配置
 * @param key 幂等键
 */
export async function instantiateDashboardTemplate(
  templateId: string,
  input: DashboardTemplateInstantiateInput,
  key: string = newIdempotencyKey(),
): Promise<DashboardImportResult> {
  const body: Record<string, unknown> = {
    target_project_id: input.targetProjectId,
    ...(input.interactionNodeMap &&
    Object.keys(input.interactionNodeMap).length > 0
      ? { interaction_node_map: input.interactionNodeMap }
      : {}),
  }
  if (input.name !== undefined) body.name = input.name
  const wire = await requestData<DashboardImportWire>(
    `/dashboard-templates/${templateId}:instantiate`,
    onPlatform({ method: 'POST', body, headers: idempotent(key) }),
  )
  return toImportResult(wire)
}
