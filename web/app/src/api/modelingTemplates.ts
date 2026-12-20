/** @fileoverview 模板建模的完整配置与生命周期接口。 */
import type {
  ModelDeployment,
  ModelingConfigurationDetail,
  ModelingInstance,
  ModelingInstanceConfigureInput,
  ModelingInstanceCreateInput,
  ModelingInstanceDeployInput,
  ModelingRun,
  ModelingTemplate,
  ModelingTemplateCreateInput,
  ModelingBuiltinTemplate,
  Page,
} from '@dt/contracts'
import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData, type RequestOptions } from './client'
import { MODELING_CANVAS_HEADERS } from './modelingCanvasProtocol'
import { newIdempotencyKey } from './idempotency'

/** 模板与实例列表基础分页查询参数。 */
interface Query {
  page: number
  size: number
  q?: string
}

/** 内置模板列表查询参数。 */
export interface BuiltinTemplateQuery extends Query {
  category?: 'all' | ModelingBuiltinTemplate['category']
}
/** 模板实例归档筛选条件。 */
export type InstanceArchiveFilter = 'active' | 'archived' | 'all'
/** 模板实例列表查询参数。 */
interface InstanceQuery extends Query {
  archived?: InstanceArchiveFilter
}

/**
 * 发送模板建模只读请求并规范化搜索关键词。
 * @param path 请求路径
 * @param signal 请求中止信号
 * @param query 查询参数
 * @param headers 附加请求头
 */
function read<T>(
  path: string,
  signal?: AbortSignal,
  query?: Query | { run_id: string },
  headers?: RequestOptions['headers'],
): Promise<T> {
  const filters = query && { ...query }
  if (filters && 'q' in filters) {
    const keyword = filters.q?.trim()
    if (keyword) filters.q = keyword
    else delete filters.q
  }
  return requestData<T>(path, {
    baseUrl: PLATFORM_BASE_URL,
    ...(headers ? { headers } : {}),
    ...(signal ? { signal } : {}),
    ...(filters ? { query: filters } : {}),
  })
}

/**
 * 发送模板建模写入请求。
 * @param path 请求路径
 * @param body 请求体载荷
 * @param method 请求方法
 */
function write<T>(
  path: string,
  body: unknown,
  method: RequestOptions['method'] = 'POST',
): Promise<T> {
  return requestData<T>(path, {
    baseUrl: PLATFORM_BASE_URL,
    method,
    body,
    headers: {
      ...MODELING_CANVAS_HEADERS,
      'Idempotency-Key': newIdempotencyKey(),
    },
  })
}

/**
 * 分页列出建模模板。
 * @param query 分页与搜索参数
 * @param signal 请求中止信号
 */
export const listTemplates = (query: Query, signal?: AbortSignal) =>
  read<Page<ModelingTemplate>>('/modeling-templates', signal, query)
/**
 * 分页列出内置建模模板。
 * @param query 分页、分类与搜索参数
 * @param signal 请求中止信号
 */
export const listBuiltinTemplates = (
  query: BuiltinTemplateQuery,
  signal?: AbortSignal,
) =>
  read<Page<ModelingBuiltinTemplate>>(
    '/modeling-builtin-templates',
    signal,
    query,
  )
/**
 * 发布新的建模模板。
 * @param body 模板创建参数
 */
export const publishTemplate = (body: ModelingTemplateCreateInput) =>
  write<ModelingTemplate>('/modeling-templates', body)
/**
 * 获取指定模板的配置详情。
 * @param id 模板标识
 * @param signal 请求中止信号
 */
export const getTemplateConfiguration = (id: string, signal?: AbortSignal) =>
  read<ModelingConfigurationDetail>(
    `/modeling-templates/${id}/configuration`,
    signal,
    undefined,
    MODELING_CANVAS_HEADERS,
  )
/**
 * 切换指定模板的启用状态。
 * @param id 模板标识
 * @param isEnabled 是否启用
 */
export const setTemplateEnabled = (id: string, isEnabled: boolean) =>
  write<ModelingTemplate>(
    `/modeling-templates/${id}`,
    { is_enabled: isEnabled },
    'PATCH',
  )
/**
 * 删除指定建模模板。
 * @param id 模板标识
 * @param signal 请求中止信号
 */
export async function deleteTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await request(`/modeling-templates/${id}`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'DELETE',
    signal,
  })
}
/**
 * 分页列出模板实例。
 * @param query 分页与归档筛选参数
 * @param signal 请求中止信号
 */
export const listInstances = (query: InstanceQuery, signal?: AbortSignal) =>
  read<Page<ModelingInstance>>('/modeling-instances', signal, query)
/**
 * 基于模板创建新实例。
 * @param body 实例创建参数
 */
export const createInstance = (body: ModelingInstanceCreateInput) =>
  write<ModelingInstance>('/modeling-instances', body)
/**
 * 获取指定模板实例详情。
 * @param id 实例标识
 * @param signal 请求中止信号
 */
export const getInstance = (id: string, signal?: AbortSignal) =>
  read<ModelingInstance>(`/modeling-instances/${id}`, signal)
/**
 * 获取指定模板实例的配置详情。
 * @param id 实例标识
 * @param signal 请求中止信号
 * @param runId 关联运行标识
 */
export const getInstanceConfiguration = (
  id: string,
  signal?: AbortSignal,
  runId?: string,
) =>
  read<ModelingConfigurationDetail>(
    `/modeling-instances/${id}/configuration`,
    signal,
    runId ? { run_id: runId } : undefined,
    MODELING_CANVAS_HEADERS,
  )
/**
 * 保存指定模板实例的配置。
 * @param id 实例标识
 * @param body 实例配置参数
 */
export const configureInstance = (
  id: string,
  body: ModelingInstanceConfigureInput,
) =>
  write<ModelingInstance>(
    `/modeling-instances/${id}/configuration`,
    body,
    'PUT',
  )
/**
 * 手动触发指定模板实例训练。
 * @param id 实例标识
 */
export const trainInstance = (id: string) =>
  write<ModelingRun>(`/modeling-instances/${id}:train`, { trigger: 'manual' })
/**
 * 归档指定模板实例。
 * @param id 实例标识
 * @param expectedRevision 预期实例版本号
 */
export const archiveInstance = (
  id: string,
  expectedRevision: ModelingInstance['revision'],
) =>
  write<ModelingInstance>(`/modeling-instances/${id}:archive`, {
    expected_revision: expectedRevision,
  })
/**
 * 恢复已归档的模板实例。
 * @param id 实例标识
 * @param expectedRevision 预期实例版本号
 */
export const restoreInstance = (
  id: string,
  expectedRevision: ModelingInstance['revision'],
) =>
  write<ModelingInstance>(`/modeling-instances/${id}:restore`, {
    expected_revision: expectedRevision,
  })
/**
 * 将指定模板实例部署为线上服务。
 * @param id 实例标识
 * @param body 部署配置参数
 */
export const deployInstance = (id: string, body: ModelingInstanceDeployInput) =>
  write<ModelDeployment>(`/modeling-instances/${id}:deploy`, body)
