/**
 * @fileoverview 模型供应商目录的接口封装（ADR-0039）。组件不直接发请求，一律经这里。
 *
 * ⚠ 这一组打的是 platform-server，每个请求都要给 `baseUrl`：漏了会静默打到
 * auth-server 上，现象是「页面永远列不出供应商」而不是一个报错。
 * ⚠ 建供应商必须带 `Idempotency-Key`：网络抖动引发的重试在没有幂等键时会
 * **建两路同名的供应商**（第二次撞 409，而用户看到的是一条莫名的冲突）。
 * ⚠ 密钥只在建与改的请求体里出现一次，任何出参里都没有它。
 */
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

const PROVIDERS = '/llm-providers'
const KINDS = '/llm-provider-kinds'
const PURPOSES = '/llm-purposes'
const POINT_EMBEDDINGS = '/llm-point-embeddings'

function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/** 登记一个模型的入参。嵌入模型必须带维数，对话模型不许带。 */
export interface LlmModelInput {
  knowledge_reasoning_effort?: KnowledgeReasoningEffort | null
  name: string
  kind: string
  has_vision: boolean
  dimensions: number | null
}

/**
 * 建一路供应商的入参。要带哪几格由 `kind` 说了算：靠登录的那些形态**不带**
 * 端点与密钥，带了后端当场拒——存下来的那一格填了、读得回来，唯独没有任何
 * 一侧会读它。
 */
export interface LlmProviderCreateInput {
  name: string
  kind: string
  base_url?: string | undefined
  api_key?: string | undefined
  is_enabled: boolean
  extra_body?: Record<string, unknown> | null | undefined
  /** 这一形态自己的那几格配置（推理档位一类）。 */
  options?: Record<string, unknown> | null | undefined
  models: LlmModelInput[]
  notes: string
}

/**
 * 改一路供应商的入参。缺省的字段不动；`api_key` 不给即沿用旧的。
 * ⚠ 没有 `kind`：改形态等于换一路接法，密钥、登录态与模型清单全部作废。
 */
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

/** 这套部署接得了哪几种供应商，各自要配哪几格。 */
export async function listKinds(
  signal?: AbortSignal,
): Promise<LlmProviderKind[]> {
  return requestData<LlmProviderKind[]>(KINDS, onPlatform({ signal }))
}

/** 列一页供应商。 */
export async function listProviders(
  query: { page?: number | undefined; size?: number | undefined } = {},
  signal?: AbortSignal,
): Promise<Page<LlmProvider>> {
  return requestData<Page<LlmProvider>>(
    PROVIDERS,
    onPlatform({ query, signal }),
  )
}

/** 建一路供应商。 */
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

/** 改一路供应商。 */
export async function updateProvider(
  providerId: string,
  input: LlmProviderUpdateInput,
): Promise<LlmProvider> {
  return requestData<LlmProvider>(
    `${PROVIDERS}/${providerId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

/** 删一路供应商。⚠ 还被用途指着时后端回 409，先把用途改指别处。 */
export async function deleteProvider(providerId: string): Promise<void> {
  await request<null>(
    `${PROVIDERS}/${providerId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/** 保存前拿表单里的地址与密钥探一次端点。不落任何东西。 */
export async function probeDraft(
  input: { kind?: string; base_url: string; api_key?: string },
  signal?: AbortSignal,
): Promise<LlmProbeResult> {
  return requestData<LlmProbeResult>(
    `${PROVIDERS}:probe`,
    onPlatform({ method: 'POST', body: input, signal }),
  )
}

/** 拿库里那一把密钥探一次端点。密钥不出门。 */
export async function probeProvider(
  providerId: string,
  signal?: AbortSignal,
): Promise<LlmProbeResult> {
  return requestData<LlmProbeResult>(
    `${PROVIDERS}/${providerId}:probe`,
    onPlatform({ method: 'POST', signal }),
  )
}

/** 全部用途，带各自此刻的分配。 */
export async function listPurposes(
  signal?: AbortSignal,
): Promise<LlmPurpose[]> {
  return requestData<LlmPurpose[]>(PURPOSES, onPlatform({ signal }))
}

/** 把一个用途指到一路供应商上的一个模型。 */
export async function assignPurpose(
  purpose: string,
  input: { provider_id: string; model_name: string },
): Promise<LlmPurpose> {
  return requestData<LlmPurpose>(
    `${PURPOSES}/${purpose}`,
    onPlatform({ method: 'PUT', body: input }),
  )
}

/** 清掉一个用途的分配，那一侧退回环境变量配的那一档。 */
export async function clearPurpose(purpose: string): Promise<void> {
  await request<null>(
    `${PURPOSES}/${purpose}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 读一路供应商的登录态（ADR-0041）。⚠ 回来的东西里没有令牌，也永远不该有。
 * @param providerId 那一路的 id
 * @param signal 中止信号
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
 * 开一次设备码登录：拿用户码与验证地址。
 * @param providerId 那一路的 id
 * @param key 幂等键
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
 * 问一次「用户点完了没」。
 * ⚠ 下一次要隔多久由**返回值**说了算：上游让慢下来时它会变大，照原间隔接着
 * 打的话，被限流的是整台机器而不只是这一次登录。
 * @param providerId 哪一路
 * @param ref 这次登录的句柄
 * @param signal 中止信号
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

/** 退出这一路的订阅账号。⚠ 整套部署共用一份，退的是所有消费方的。 */
export async function forgetCredential(providerId: string): Promise<void> {
  await request<null>(
    `${PROVIDERS}/${providerId}/credential`,
    onPlatform({ method: 'DELETE' }),
  )
}

/** 读取点位智能搜索的嵌入模型配置与向量生成进度。 */
export async function readPointEmbeddingStatus(
  signal?: AbortSignal,
): Promise<PointEmbeddingStatus> {
  return requestData<PointEmbeddingStatus>(
    POINT_EMBEDDINGS,
    onPlatform({ signal }),
  )
}

/** 确认当前智能搜索嵌入模型并启动点位向量全量重建或重试失败项。 */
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
