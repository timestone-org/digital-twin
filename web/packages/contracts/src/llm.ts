/**
 * @fileoverview 模型供应商目录、用途分配、登录凭据与点位嵌入索引状态的对外契约。
 */

import type { KnowledgeReasoningEffort } from './knowledge'

// 供应商登记的模型种类
export const LLM_MODEL_KINDS = [
  'chat',
  'embedding',
  'rerank',
  'parser',
  'asr',
] as const
/** 供应商模型种类。 */
export type LlmModelKind = (typeof LLM_MODEL_KINDS)[number]

// 重排接口协议方言
export const LLM_RERANK_DIALECTS = ['jina', 'dashscope'] as const
/** 重排接口协议方言代码。 */
export type LlmRerankDialectCode = (typeof LLM_RERANK_DIALECTS)[number]

// 供应商接入形态
export const LLM_PROVIDER_KINDS = [
  'openai_compat',
  'codex_oauth',
  'mineru',
  'funasr',
] as const
/** 供应商接入形态代码。 */
export type LlmProviderKindCode = (typeof LLM_PROVIDER_KINDS)[number]

// 模型用途所属消费方
export const LLM_CONSUMERS = ['assistant', 'knowledge', 'platform'] as const
/** 模型用途消费方。 */
export type LlmConsumer = (typeof LLM_CONSUMERS)[number]

// 全部模型用途编码
export const LLM_PURPOSES = [
  'assistant.chat',
  'assistant.workflow',
  'assistant.vision',
  'assistant.summary',
  'assistant.embedding',
  'knowledge.chat',
  'knowledge.embedding',
  'knowledge.rerank',
  'knowledge.parse',
  'knowledge.asr',
  'platform.embedding',
] as const

/** 重排协议方言描述项。 */
export interface LlmRerankDialect {
  code: string
  label: string
  description: string
}

/** 供应商地址预设项。 */
export interface LlmProviderPreset {
  code: string
  label: string
  base_url: string
}

/** 供应商接入形态元数据。 */
export interface LlmProviderKind {
  code: string
  label: string
  description: string
  /** 是否需要配置端点地址。 */
  is_endpoint_required: boolean
  /** 是否需要设备码登录。 */
  is_login_required: boolean
  /** 该形态支持的模型种类列表。 */
  model_kinds: string[]
  /** 支持接入该形态的消费方列表。 */
  consumers: string[]
  /** 可选推理档位列表。 */
  efforts: string[]
  /** 支持的重排协议方言列表。 */
  rerank_dialects: LlmRerankDialect[]
  presets: LlmProviderPreset[]
}

/** 供应商上登记的单个模型配置。 */
export interface LlmModel {
  knowledge_reasoning_effort?: KnowledgeReasoningEffort | null
  name: string
  kind: string
  has_vision: boolean
  /** 嵌入模型向量维数；非嵌入模型为空。 */
  dimensions: number | null
}

/** 模型供应商配置详情。 */
export interface LlmProvider {
  id: string
  name: string
  /** 接入形态标识。 */
  kind: string
  /** 端点基础地址。 */
  base_url: string
  /** 脱敏后的密钥尾部提示。 */
  api_key_hint: string
  is_enabled: boolean
  /** 透传给端点的额外请求参数。 */
  extra_body: Record<string, unknown> | null
  /** 接入形态专有选项。 */
  options: Record<string, unknown> | null
  models: LlmModel[]
  notes: string
  /** 当前绑定到该供应商的用途码列表。 */
  assigned_purposes: string[]
  updated_by: string | null
  created_at: string
  updated_at: string
}

/** 端点连通性探测结果。 */
export interface LlmProbeResult {
  is_ok: boolean
  /** 探测结果说明。 */
  message: string
  /** 端点返回的可用模型名称列表。 */
  model_names: string[]
}

/** 模型用途定义与当前分配目标。 */
export interface LlmPurpose {
  purpose: string
  label: string
  description: string
  kind: string
  consumer: string
  is_vision_required: boolean
  /** 未分配时是否存在环境变量默认回退。 */
  has_env_default: boolean
  provider_id: string | null
  provider_name: string | null
  model_name: string | null
  updated_at: string | null
}

/** 供应商登录凭据状态（不含令牌明文）。 */
export interface LlmCredential {
  provider_id: string
  is_connected: boolean
  /** 脱敏账号标识。 */
  account_label: string | null
  plan_label: string | null
  expires_at: string | null
  last_refresh_at: string | null
  /** 最近一次续期失败原因。 */
  last_error: string | null
}

/** 发起设备码登录的响应。 */
export interface LlmDeviceLoginStart {
  /** 本次登录会话句柄。 */
  ref: string
  user_code: string
  verification_uri: string
  /** 建议轮询间隔（秒）。 */
  interval_s: number
  expires_in_s: number
}

/** 设备码登录轮询结果。 */
export interface LlmDeviceLoginPoll {
  is_done: boolean
  /** 下一次建议轮询间隔（秒）。 */
  interval_s: number
  credential: LlmCredential | null
}

// 点位智能搜索向量索引运行状态
export const POINT_EMBEDDING_INDEX_STATES = [
  'ready',
  'rebuilding',
  'needs_rebuild',
  'unconfigured',
  'unavailable',
] as const
/** 点位智能搜索向量索引状态。 */
export type PointEmbeddingIndexState =
  (typeof POINT_EMBEDDING_INDEX_STATES)[number]

// 点位智能搜索向量重建模式
export const POINT_EMBEDDING_REBUILD_MODES = ['full', 'retry_failed'] as const
/** 点位智能搜索向量重建模式。 */
export type PointEmbeddingRebuildMode =
  (typeof POINT_EMBEDDING_REBUILD_MODES)[number]

/** 点位智能搜索嵌入模型展示信息。 */
export interface PointEmbeddingModel {
  purpose: string | null
  provider_name: string | null
  model_name: string | null
  dimensions: number | null
  is_fallback: boolean
}

/** 触发点位向量重建的请求参数。 */
export interface PointEmbeddingRebuildInput {
  mode?: PointEmbeddingRebuildMode
}

/** 点位智能搜索嵌入状态与重建进度。 */
export interface PointEmbeddingStatus {
  status: PointEmbeddingIndexState
  is_rebuild_required: boolean
  total_points: number
  indexed_points: number
  pending_points: number
  failed_points: number
  active_indexed_points: number
  configured: PointEmbeddingModel | null
  active: PointEmbeddingModel | null
  rebuild_epoch: number
  rebuild_requested_at: string | null
  last_indexed_at: string | null
  note: string | null
}
