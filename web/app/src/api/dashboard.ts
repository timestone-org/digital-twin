/**
 * @fileoverview 大屏与项目管理接口封装，提供项目及大屏增删改查、布局整体替换与引用自检能力。
 */
import type {
  BindingSourceKind,
  BindingTransform,
  DashboardPayload,
  Page,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData, type RequestOptions } from './client'
import type {
  DashboardSummary,
  DashboardSummaryWire,
  DashboardWire,
  ProjectSummary,
  ProjectWire,
} from './dashboardWire'
import { toDashboard, toDashboardSummary, toProject } from './dashboardWire'
import { newIdempotencyKey } from './idempotency'

export const DASHBOARD_VERSION_CONFLICT_CODE = 41007 // 大屏行版本冲突错误码

/** 布局整体替换中的单条绑定输入。 */
export interface LayoutBindingInput {
  id?: string
  field_key: string
  source_kind: BindingSourceKind
  node_key?: string | null
  static_value_json?: unknown
  compute_json?: Record<string, unknown> | null
  /** 序列或历史绑定的取数明细配置。 */
  detail_json?: Record<string, unknown> | null
  transform_json?: BindingTransform | null
}

/** 布局整体替换中的单个画布节点输入。 */
export interface LayoutNodeInput {
  id: string
  parent_id: string | null
  client_key?: string | null
  module_type: string
  x: number
  y: number
  w: number
  h: number
  z_index: number
  is_visible: boolean
  config_json: Record<string, unknown>
  bindings: LayoutBindingInput[]
}

/** 布局整体替换请求参数。 */
export interface ReplaceLayoutInput {
  expectedVersion: number
  nodes: readonly LayoutNodeInput[]
}

/** 大屏列表查询参数。 */
export interface DashboardListQuery {
  signal?: AbortSignal | undefined
  projectId?: string | undefined
  q?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

/** 创建大屏的请求参数。 */
export interface DashboardCreateInput {
  projectId: string
  name: string
  description?: string | undefined
  designWidth?: number | undefined
  designHeight?: number | undefined
}

/** 更新大屏的请求参数。 */
export interface DashboardPatchInput {
  name?: string | undefined
  description?: string | null | undefined
  designWidth?: number | undefined
  designHeight?: number | undefined
  /** 大屏主题覆盖配置。 */
  themeJson?: Record<string, unknown> | undefined
  /** 大屏页面级外观与编辑选项配置。 */
  chromeJson?: Record<string, unknown> | undefined
  /** 期望的大屏版本号，用于并发冲突检测。 */
  expectedVersion?: number | undefined
}

/** 布局自检发现的单条引用问题。 */
export interface LayoutIssue {
  field: string
  code: string
  message: string
}

/** 大屏布局自检报告。 */
export interface ValidationReport {
  dashboardId: string
  isValid: boolean
  issues: LayoutIssue[]
}

/** 大屏布局自检报告传输对象结构。 */
export interface ValidationReportWire {
  dashboard_id: string
  is_valid: boolean
  issues: LayoutIssue[]
}

/**
 * 为请求补充平台服务基础地址。
 * @param options 原始请求选项
 */
export function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 构造写操作所需的幂等键请求头。
 * @param key 幂等键
 */
export function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/**
 * 分页查询大屏项目列表。
 * @param query 关键词与分页参数
 */
export async function listProjects(
  query: { q?: string | undefined; page?: number; size?: number } = {},
): Promise<Page<ProjectSummary>> {
  const page = await requestData<Page<ProjectWire>>(
    '/dashboard-projects',
    onPlatform({ query }),
  )
  return { ...page, items: page.items.map(toProject) }
}

/**
 * 创建大屏项目。
 * @param input 项目名称与描述
 * @param key 幂等键
 */
export async function createProject(
  input: { name: string; description?: string | undefined },
  key: string = newIdempotencyKey(),
): Promise<ProjectSummary> {
  const created = await requestData<ProjectWire>(
    '/dashboard-projects',
    onPlatform({
      method: 'POST',
      body: { name: input.name, description: input.description ?? null },
      headers: idempotent(key),
    }),
  )
  return toProject(created)
}

/** 更新大屏项目的可修改字段。 */
export interface ProjectPatchInput {
  name?: string | undefined
  description?: string | null | undefined
  themeJson?: Record<string, unknown> | undefined
  brandJson?: Record<string, unknown> | undefined
}

/**
 * 更新指定大屏项目配置。
 * @param projectId 项目标识
 * @param patch 待更新字段
 * @param key 幂等键
 */
export async function updateProject(
  projectId: string,
  patch: ProjectPatchInput,
  key: string = newIdempotencyKey(),
): Promise<ProjectSummary> {
  const body: Record<string, unknown> = {}
  if (patch.name !== undefined) body.name = patch.name
  if (patch.description !== undefined) body.description = patch.description
  if (patch.themeJson !== undefined) body.theme_json = patch.themeJson
  if (patch.brandJson !== undefined) body.brand_json = patch.brandJson
  const wire = await requestData<ProjectWire>(
    `/dashboard-projects/${projectId}`,
    onPlatform({ method: 'PATCH', body, headers: idempotent(key) }),
  )
  return toProject(wire)
}

/**
 * 删除指定大屏项目及其下属大屏。
 * @param projectId 项目标识
 */
export async function deleteProject(projectId: string): Promise<void> {
  await request<null>(
    `/dashboard-projects/${projectId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 分页查询大屏列表摘要。
 * @param query 项目、关键词、分页与取消信号
 */
export async function listDashboards(
  query: DashboardListQuery = {},
): Promise<Page<DashboardSummary>> {
  const page = await requestData<Page<DashboardSummaryWire>>(
    '/dashboards',
    onPlatform({
      signal: query.signal,
      query: {
        project_id: query.projectId,
        q: query.q,
        page: query.page,
        size: query.size,
      },
    }),
  )
  return { ...page, items: page.items.map(toDashboardSummary) }
}

/**
 * 获取指定大屏完整数据。
 * @param dashboardId 大屏标识
 * @param signal 请求取消信号
 */
export async function getDashboard(
  dashboardId: string,
  signal?: AbortSignal,
): Promise<DashboardPayload> {
  const wire = await requestData<DashboardWire>(
    `/dashboards/${dashboardId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
  return toDashboard(wire)
}

/**
 * 在指定项目下创建大屏。
 * @param input 大屏创建参数
 * @param key 幂等键
 */
export async function createDashboard(
  input: DashboardCreateInput,
  key: string = newIdempotencyKey(),
): Promise<DashboardPayload> {
  const body: Record<string, unknown> = {
    project_id: input.projectId,
    name: input.name,
    description: input.description ?? null,
  }
  if (input.designWidth !== undefined) body.design_width = input.designWidth
  if (input.designHeight !== undefined) body.design_height = input.designHeight
  const wire = await requestData<DashboardWire>(
    '/dashboards',
    onPlatform({ method: 'POST', body, headers: idempotent(key) }),
  )
  return toDashboard(wire)
}

/**
 * 更新指定大屏属性与外观配置。
 * @param dashboardId 大屏标识
 * @param patch 待更新字段
 * @param key 幂等键
 */
export async function updateDashboard(
  dashboardId: string,
  patch: DashboardPatchInput,
  key: string = newIdempotencyKey(),
): Promise<DashboardPayload> {
  const body: Record<string, unknown> = {}
  if (patch.name !== undefined) body.name = patch.name
  if (patch.description !== undefined) body.description = patch.description
  if (patch.designWidth !== undefined) body.design_width = patch.designWidth
  if (patch.designHeight !== undefined) body.design_height = patch.designHeight
  if (patch.themeJson !== undefined) body.theme_json = patch.themeJson
  if (patch.chromeJson !== undefined) body.chrome_json = patch.chromeJson
  if (patch.expectedVersion !== undefined)
    body.expected_version = patch.expectedVersion
  const wire = await requestData<DashboardWire>(
    `/dashboards/${dashboardId}`,
    onPlatform({ method: 'PATCH', body, headers: idempotent(key) }),
  )
  return toDashboard(wire)
}

/**
 * 删除指定大屏。
 * @param dashboardId 大屏标识
 */
export async function deleteDashboard(dashboardId: string): Promise<void> {
  await request<null>(
    `/dashboards/${dashboardId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 整体替换指定大屏的节点树与绑定配置。
 * @param dashboardId 大屏标识
 * @param input 期望版本号与完整节点列表
 * @param key 幂等键
 */
export async function replaceLayout(
  dashboardId: string,
  input: ReplaceLayoutInput,
  key: string = newIdempotencyKey(),
): Promise<DashboardPayload> {
  const wire = await requestData<DashboardWire>(
    `/dashboards/${dashboardId}:replace-layout`,
    onPlatform({
      method: 'POST',
      body: { expected_version: input.expectedVersion, nodes: input.nodes },
      headers: idempotent(key),
    }),
  )
  return toDashboard(wire)
}

/**
 * 执行大屏引用自检并返回问题报告。
 * @param dashboardId 大屏标识
 */
export async function validateDashboard(
  dashboardId: string,
): Promise<ValidationReport> {
  const wire = await requestData<ValidationReportWire>(
    `/dashboards/${dashboardId}:validate`,
    onPlatform({ method: 'POST' }),
  )
  return {
    dashboardId: wire.dashboard_id,
    isValid: wire.is_valid,
    issues: wire.issues,
  }
}
