/** @fileoverview 模型供应商目录、用途分配、登录凭据与点位嵌入向量管理的接口封装。 */
import type {
  KnowledgeReasoningEffort,
  LlmCredential,
  LlmDeviceLoginPoll,
  LlmDeviceLoginStart,
  LlmProbeResult,
  LlmProvider,
  LlmProviderKind,
  LlmPurpose,
  Page,
  PointEmbeddingRebuildInput,
  PointEmbeddingStatus,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

const PROVIDERS = '/llm-providers' // 模型供应商资源路径前缀
const KINDS = '/llm-provider-kinds' // 供应商类型目录路径
const PURPOSES = '/llm-purposes' // 模型用途分配路径前缀
const POINT_EMBEDDINGS = '/llm-point-embeddings' // 点位嵌入向量管理路径前缀

/**
 * 为请求补充平台服务地址选项。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/** 供应商模型登记入参。 */
export interface LlmModelInput {
  knowledge_reasoning_effort?: KnowledgeReasoningEffort | null
  name: string
  kind: string
  has_vision: boolean
  dimensions: number | null
}

/** 创建模型供应商的入参。 */
export interface LlmProviderCreateInput {
  name: string
  kind: string
  base_url?: string | undefined
  api_key?: string | undefined
  is_enabled: boolean
  extra_body?: Record<string, unknown> | null | undefined
  options?: Record<string, unknown> | null | undefined
  models: LlmModelInput[]
  notes: string
}

/** 更新模型供应商的入参。 */
export interface LlmProviderUpdateInput {
  name?: string | undefined
  base_url?: string | undefined
  api_key?: string | undefined
  is_enabled?: boolean | undefined
  extra_body?: Record<string, unknown> | null | undefined
  options?: Record<string, unknown> | null | undefined
  models?: LlmModelInput[] | undefined
  notes?: string | undefined
}

/**
 * 列出部署支持的模型供应商类型。
 * @param signal 请求中止信号
 */
export async function listKinds(
  signal?: AbortSignal,
): Promise<LlmProviderKind[]> {
  return requestData<LlmProviderKind[]>(KINDS, onPlatform({ signal }))
}

/**
 * 分页列出模型供应商。
 * @param query 分页查询参数
 * @param signal 请求中止信号
 */
export async function listProviders(
  query: { page?: number | undefined; size?: number | undefined } = {},
  signal?: AbortSignal,
): Promise<Page<LlmProvider>> {
  return requestData<Page<LlmProvider>>(
    PROVIDERS,
    onPlatform({ query, signal }),
  )
}

/**
 * 创建新的模型供应商。
 * @param input 供应商创建参数
 * @param key 请求幂等键
 */
export async function createProvider(
  input: LlmProviderCreateInput,
  key: string = newIdempotencyKey(),
): Promise<LlmProvider> {
  return requestData<LlmProvider>(
    PROVIDERS,
    onPlatform({
      method: 'POST',
      body: input,
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/**
 * 更新指定模型供应商配置。
 * @param providerId 供应商标识
 * @param input 供应商更新参数
 */
export async function updateProvider(
  providerId: string,
  input: LlmProviderUpdateInput,
): Promise<LlmProvider> {
  return requestData<LlmProvider>(
    `${PROVIDERS}/${providerId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

/**
 * 删除指定模型供应商。
 * @param providerId 供应商标识
 */
export async function deleteProvider(providerId: string): Promise<void> {
  await request<null>(
    `${PROVIDERS}/${providerId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 使用草稿配置探测供应商端点连通性。
 * @param input 待探测的端点与凭据参数
 * @param signal 请求中止信号
 */
export async function probeDraft(
  input: { kind?: string; base_url: string; api_key?: string },
  signal?: AbortSignal,
): Promise<LlmProbeResult> {
  return requestData<LlmProbeResult>(
    `${PROVIDERS}:probe`,
    onPlatform({ method: 'POST', body: input, signal }),
  )
}

/**
 * 使用已保存凭据探测指定供应商端点连通性。
 * @param providerId 供应商标识
 * @param signal 请求中止信号
 */
export async function probeProvider(
  providerId: string,
  signal?: AbortSignal,
): Promise<LlmProbeResult> {
  return requestData<LlmProbeResult>(
    `${PROVIDERS}/${providerId}:probe`,
    onPlatform({ method: 'POST', signal }),
  )
}

/**
 * 列出全部模型用途及其当前分配。
 * @param signal 请求中止信号
 */
export async function listPurposes(
  signal?: AbortSignal,
): Promise<LlmPurpose[]> {
  return requestData<LlmPurpose[]>(PURPOSES, onPlatform({ signal }))
}

/**
 * 为指定用途绑定供应商模型。
 * @param purpose 用途标识
 * @param input 绑定目标供应商与模型名
 */
export async function assignPurpose(
  purpose: string,
  input: { provider_id: string; model_name: string },
): Promise<LlmPurpose> {
  return requestData<LlmPurpose>(
    `${PURPOSES}/${purpose}`,
    onPlatform({ method: 'PUT', body: input }),
  )
}

/**
 * 清除指定用途的模型分配。
 * @param purpose 用途标识
 */
export async function clearPurpose(purpose: string): Promise<void> {
  await request<null>(
    `${PURPOSES}/${purpose}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 读取指定供应商的登录态信息。
 * @param providerId 供应商标识
 * @param signal 请求中止信号
 */
export async function readCredential(
  providerId: string,
  signal?: AbortSignal,
): Promise<LlmCredential | null> {
  return request<LlmCredential>(
    `${PROVIDERS}/${providerId}/credential`,
    onPlatform({ signal }),
  )
}

/**
 * 为指定供应商发起设备码登录流程。
 * @param providerId 供应商标识
 * @param key 请求幂等键
 */
export async function startDeviceLogin(
  providerId: string,
  key: string = newIdempotencyKey(),
): Promise<LlmDeviceLoginStart> {
  return requestData<LlmDeviceLoginStart>(
    `${PROVIDERS}/${providerId}/credential:start-login`,
    onPlatform({ method: 'POST', headers: { 'Idempotency-Key': key } }),
  )
}

/**
 * 轮询设备码登录授权状态。
 * @param providerId 供应商标识
 * @param ref 登录流程句柄
 * @param signal 请求中止信号
 */
export async function pollDeviceLogin(
  providerId: string,
  ref: string,
  signal?: AbortSignal,
): Promise<LlmDeviceLoginPoll> {
  return requestData<LlmDeviceLoginPoll>(
    `${PROVIDERS}/${providerId}/credential:poll-login`,
    onPlatform({ method: 'POST', body: { ref }, signal }),
  )
}

/**
 * 清除指定供应商的订阅账号登录态。
 * @param providerId 供应商标识
 */
export async function forgetCredential(providerId: string): Promise<void> {
  await request<null>(
    `${PROVIDERS}/${providerId}/credential`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 读取点位智能搜索的嵌入模型配置与向量生成进度。
 * @param signal 请求中止信号
 */
export async function readPointEmbeddingStatus(
  signal?: AbortSignal,
): Promise<PointEmbeddingStatus> {
  return requestData<PointEmbeddingStatus>(
    POINT_EMBEDDINGS,
    onPlatform({ signal }),
  )
}

/**
 * 启动点位嵌入向量重建或重试任务。
 * @param input 重建参数
 * @param key 请求幂等键
 */
export async function rebuildPointEmbeddings(
  input: PointEmbeddingRebuildInput = { mode: 'full' },
  key: string = newIdempotencyKey(),
): Promise<PointEmbeddingStatus> {
  return requestData<PointEmbeddingStatus>(
    `${POINT_EMBEDDINGS}:rebuild`,
    onPlatform({
      method: 'POST',
      body: input,
      headers: { 'Idempotency-Key': key },
    }),
  )
}
