/** @fileoverview 知识库接口响应数据到前端领域模型的结构定义与校验转换。 */
import type {
  KnowledgeDocumentStatus,
  KnowledgeStrategy,
  KnowledgeVectorStatus,
} from '@dt/contracts'
import {
  KNOWLEDGE_DOCUMENT_STATUSES,
  KNOWLEDGE_STRATEGIES,
  KNOWLEDGE_VECTOR_STATUSES,
} from '@dt/contracts'

import { TransportError } from './client'

/** 知识库信息。 */
export interface KnowledgeBase {
  id: string
  name: string
  description: string
  strategy: KnowledgeStrategy
  embeddingModel: string | null
  dimensions: number | null
  vectorStatus?: KnowledgeVectorStatus | 'unknown'
  documentCount: number
  createdAt: string
}

/** 知识库来源信息。 */
export interface KnowledgeSource {
  canChangeIdentity?: boolean
  id: string
  baseId: string
  kind: string
  name: string
  config: Record<string, unknown>
  lastSyncedAt: string | null
  lastError: string
}

/** 知识库文档信息。 */
export interface KnowledgeDocument {
  id: string
  title: string
  status: KnowledgeDocumentStatus
  failureReason: string
  chunkCount: number
  sizeBytes: number
  hasRaw: boolean
  createdAt: string
  readyAt: string | null
}

/** 单条检索召回结果。 */
export interface KnowledgeHit {
  chunkId: string
  documentTitle: string
  where: string
  headingPath: string
  text: string
  score: number
  why: string
}

/** 单次知识库检索结果。 */
export interface KnowledgeSearchResult {
  hits: KnowledgeHit[]
  strategy: string
  note: string
}

/** 文档直传凭证。 */
export interface KnowledgeUploadTicket {
  documentId: string
  url: string
  fields: Record<string, string>
  expiresSeconds: number
}

/** 向量与关键词索引通道状态。 */
export interface KnowledgeIndexLanes {
  vector: string
  keyword: string
  reason: string
}

/** 重排通道状态。 */
export interface KnowledgeRerankLane {
  isEnabled: boolean
  model: string
  reason: string
}

/** 知识库部署能力配置。 */
export interface KnowledgeCapability {
  supportsBaseMetadata?: boolean
  isEmbeddingEnabled: boolean
  isModelEnabled: boolean
  isAsrEnabled: boolean
  chatMaxActiveLiveCards?: number
  strategies: string[]
  readyStrategies: string[]
  sourceKinds: string[]
  acceptedSuffixes: string[]
  index: KnowledgeIndexLanes
  rerank: KnowledgeRerankLane
}

/**
 * 判断值是否为非数组普通对象。
 * @param value 待判断值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将未知值规范化为字符串。
 * @param value 待转换值
 */
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值规范化为有限数值，缺省为零。
 * @param value 待转换值
 */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 将未知值规范化为非空字符串或空值。
 * @param value 待转换值
 */
function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * 将未知值规范化为布尔标志。
 * @param value 待转换值
 */
function flag(value: unknown): boolean {
  return value === true
}

/**
 * 将未知值规范化为有限数值或空值。
 * @param value 待转换值
 */
function nullableCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 从未知值提取非空字符串数组。
 * @param value 待转换值
 */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter((one) => one !== '') : []
}

/**
 * 校验并将检索策略值收窄为已知枚举成员。
 * @param value 原始策略值
 */
function strategyOf(value: unknown): KnowledgeStrategy {
  const found = KNOWLEDGE_STRATEGIES.find((one) => one === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的检索策略：${text(value)}`)
  }
  return found
}

/**
 * 将文档状态值收窄为已知状态，未知状态回落为待处理。
 * @param value 原始状态值
 */
function statusOf(value: unknown): KnowledgeDocumentStatus {
  return KNOWLEDGE_DOCUMENT_STATUSES.find((one) => one === value) ?? 'pending'
}

/**
 * 校验值是否为对象结构，不符时抛出传输错误。
 * @param value 原始响应值
 * @param what 对象业务名称
 */
function record(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TransportError(0, `${what}的响应格式不对`)
  }
  return value
}

/**
 * 将原始响应转换为知识库对象。
 * @param value 原始响应值
 */
export function toBase(value: unknown): KnowledgeBase {
  const row = record(value, '知识库')
  return {
    id: text(row.id),
    name: text(row.name),
    description: text(row.description),
    strategy: strategyOf(row.retrieval_strategy),
    embeddingModel: nullableText(row.embedding_model),
    dimensions: nullableCount(row.dimensions),
    ...(row.vector_status === undefined
      ? {}
      : {
          vectorStatus:
            KNOWLEDGE_VECTOR_STATUSES.find(
              (one) => one === row.vector_status,
            ) ?? 'unknown',
        }),
    documentCount: count(row.document_count),
    createdAt: text(row.created_at),
  }
}

/**
 * 将原始响应转换为知识库来源对象。
 * @param value 原始响应值
 */
export function toSource(value: unknown): KnowledgeSource {
  const row = record(value, '来源')
  return {
    ...(typeof row.can_change_identity === 'boolean'
      ? { canChangeIdentity: row.can_change_identity }
      : {}),
    id: text(row.id),
    baseId: text(row.base_id),
    kind: text(row.kind),
    name: text(row.name),
    lastSyncedAt: nullableText(row.last_synced_at),
    config: isRecord(row.config) ? row.config : {},
    lastError: text(row.last_error),
  }
}

/**
 * 将原始响应转换为知识库文档对象。
 * @param value 原始响应值
 */
export function toDocument(value: unknown): KnowledgeDocument {
  const row = record(value, '文档')
  return {
    id: text(row.id),
    title: text(row.title),
    status: statusOf(row.status),
    failureReason: text(row.failure_reason),
    chunkCount: count(row.chunk_count),
    sizeBytes: count(row.byte_size),
    hasRaw: flag(row.has_raw),
    createdAt: text(row.created_at),
    readyAt: nullableText(row.ready_at),
  }
}

/**
 * 将原始响应转换为单条检索召回结果。
 * @param value 原始响应值
 */
function toHit(value: unknown): KnowledgeHit {
  const row = record(value, '召回')
  const locator = isRecord(row.locator) ? row.locator : {}
  return {
    chunkId: text(row.chunk_id),
    documentTitle: text(row.document_title),
    where: text(locator.label),
    headingPath: text(row.heading_path),
    text: text(row.text),
    score: count(row.score),
    why: text(row.why),
  }
}

/**
 * 将原始响应转换为检索结果对象。
 * @param value 原始响应值
 */
export function toSearchResult(value: unknown): KnowledgeSearchResult {
  const row = record(value, '检索')
  const hits = Array.isArray(row.hits) ? row.hits : []
  return {
    hits: hits.map(toHit),
    strategy: text(row.strategy),
    note: text(row.note),
  }
}

/**
 * 将原始响应转换为文档直传凭证对象。
 * @param value 原始响应值
 */
export function toUploadTicket(value: unknown): KnowledgeUploadTicket {
  const row = record(value, '直传凭证')
  const fields = isRecord(row.fields) ? row.fields : {}
  const pairs: Record<string, string> = {}
  for (const [name, one] of Object.entries(fields)) {
    pairs[name] = text(one)
  }
  return {
    documentId: text(row.document_id),
    url: text(row.url),
    fields: pairs,
    expiresSeconds: count(row.expires_seconds),
  }
}

/**
 * 将原始响应转换为知识库能力配置对象。
 * @param value 原始响应值
 */
export function toCapability(value: unknown): KnowledgeCapability {
  const row = record(value, '能力')
  const index = record(row.index, '索引档')
  return {
    supportsBaseMetadata: row.supports_base_metadata === true,
    isEmbeddingEnabled: row.is_embedding_enabled === true,
    isModelEnabled: row.is_model_enabled === true,
    isAsrEnabled: row.is_asr_enabled === true,
    ...(typeof row.chat_max_active_live_cards === 'number' &&
    Number.isSafeInteger(row.chat_max_active_live_cards) &&
    row.chat_max_active_live_cards > 0
      ? { chatMaxActiveLiveCards: row.chat_max_active_live_cards }
      : {}),
    strategies: strings(row.strategies),
    readyStrategies: strings(row.ready_strategies),
    sourceKinds: strings(row.source_kinds),
    acceptedSuffixes: strings(row.accepted_suffixes),
    index: {
      vector: text(index.vector),
      keyword: text(index.keyword),
      reason: text(index.reason),
    },
    rerank: toRerankLane(row.rerank),
  }
}

/**
 * 将原始响应转换为重排通道状态，缺省视为未启用。
 * @param value 原始响应值
 */
function toRerankLane(value: unknown): KnowledgeRerankLane {
  const row = isRecord(value) ? value : {}
  return {
    isEnabled: row.is_enabled === true,
    model: text(row.model),
    reason: text(row.reason),
  }
}
