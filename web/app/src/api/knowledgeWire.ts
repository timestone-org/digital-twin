/** @fileoverview 知识库接口线形响应到前端领域模型的结构定义与转换。 */
import type {
  KnowledgeBase as KnowledgeBaseWire,
  KnowledgeCapability as KnowledgeCapabilityWire,
  KnowledgeDocument as KnowledgeDocumentWire,
  KnowledgeDocumentStatus,
  KnowledgeHit as KnowledgeHitWire,
  KnowledgeSearchResult as KnowledgeSearchResultWire,
  KnowledgeSource as KnowledgeSourceWire,
  KnowledgeStrategy,
  KnowledgeUploadTicket as KnowledgeUploadTicketWire,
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
 * 校验并将检索策略值收窄为已知枚举成员。
 * @param value 原始策略值
 */
function strategyOf(value: string): KnowledgeStrategy {
  const found = KNOWLEDGE_STRATEGIES.find((one) => one === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的检索策略：${value}`)
  }
  return found
}

/**
 * 将向量状态值收窄为已知状态，未知取值归为未知态。
 * @param value 原始向量状态值
 */
function vectorStatusOf(value: string): KnowledgeVectorStatus | 'unknown' {
  return KNOWLEDGE_VECTOR_STATUSES.find((one) => one === value) ?? 'unknown'
}

/**
 * 将文档状态值收窄为已知状态，未知状态回落为待处理。
 * @param value 原始状态值
 */
function statusOf(value: string): KnowledgeDocumentStatus {
  return KNOWLEDGE_DOCUMENT_STATUSES.find((one) => one === value) ?? 'pending'
}

/**
 * 将知识库线形响应转换为前端模型。
 * @param wire 知识库线形响应
 */
export function toBase(wire: KnowledgeBaseWire): KnowledgeBase {
  return {
    id: wire.id,
    name: wire.name,
    description: wire.description,
    strategy: strategyOf(wire.retrieval_strategy),
    embeddingModel:
      wire.embedding_model !== null && wire.embedding_model !== ''
        ? wire.embedding_model
        : null,
    dimensions: wire.dimensions,
    ...(wire.vector_status === undefined
      ? {}
      : { vectorStatus: vectorStatusOf(wire.vector_status) }),
    documentCount: wire.document_count,
    createdAt: wire.created_at,
  }
}

/**
 * 将知识库来源线形响应转换为前端模型。
 * @param wire 知识库来源线形响应
 */
export function toSource(wire: KnowledgeSourceWire): KnowledgeSource {
  return {
    ...(wire.can_change_identity === undefined
      ? {}
      : { canChangeIdentity: wire.can_change_identity }),
    id: wire.id,
    baseId: wire.base_id,
    kind: wire.kind,
    name: wire.name,
    lastSyncedAt: wire.last_synced_at,
    config: wire.config,
    lastError: wire.last_error,
  }
}

/**
 * 将知识库文档线形响应转换为前端模型。
 * @param wire 知识库文档线形响应
 */
export function toDocument(wire: KnowledgeDocumentWire): KnowledgeDocument {
  return {
    id: wire.id,
    title: wire.title,
    status: statusOf(wire.status),
    failureReason: wire.failure_reason,
    chunkCount: wire.chunk_count,
    sizeBytes: wire.byte_size,
    hasRaw: wire.has_raw,
    createdAt: wire.created_at,
    readyAt: wire.ready_at,
  }
}

/**
 * 将单条检索召回线形响应转换为前端模型。
 * @param wire 单条召回线形响应
 */
function toHit(wire: KnowledgeHitWire): KnowledgeHit {
  return {
    chunkId: wire.chunk_id,
    documentTitle: wire.document_title,
    where: wire.locator.label,
    headingPath: wire.heading_path,
    text: wire.text,
    score: wire.score,
    why: wire.why,
  }
}

/**
 * 将检索结果线形响应转换为前端模型。
 * @param wire 检索结果线形响应
 */
export function toSearchResult(
  wire: KnowledgeSearchResultWire,
): KnowledgeSearchResult {
  return {
    hits: wire.hits.map(toHit),
    strategy: wire.strategy,
    note: wire.note,
  }
}

/**
 * 将文档直传凭证线形响应转换为前端模型。
 * @param wire 文档直传凭证线形响应
 */
export function toUploadTicket(
  wire: KnowledgeUploadTicketWire,
): KnowledgeUploadTicket {
  return {
    documentId: wire.document_id,
    url: wire.url,
    fields: wire.fields,
    expiresSeconds: wire.expires_seconds,
  }
}

/**
 * 将知识库能力线形响应转换为前端模型。
 * @param wire 知识库能力线形响应
 */
export function toCapability(
  wire: KnowledgeCapabilityWire,
): KnowledgeCapability {
  return {
    supportsBaseMetadata: wire.supports_base_metadata === true,
    isEmbeddingEnabled: wire.is_embedding_enabled,
    isModelEnabled: wire.is_model_enabled,
    isAsrEnabled: wire.is_asr_enabled,
    ...(wire.chat_max_active_live_cards !== undefined &&
    Number.isSafeInteger(wire.chat_max_active_live_cards) &&
    wire.chat_max_active_live_cards > 0
      ? { chatMaxActiveLiveCards: wire.chat_max_active_live_cards }
      : {}),
    strategies: wire.strategies,
    readyStrategies: wire.ready_strategies,
    sourceKinds: wire.source_kinds,
    acceptedSuffixes: wire.accepted_suffixes,
    index: {
      vector: wire.index.vector,
      keyword: wire.index.keyword,
      reason: wire.index.reason,
    },
    rerank: {
      isEnabled: wire.rerank.is_enabled,
      model: wire.rerank.model,
      reason: wire.rerank.reason,
    },
  }
}
