/** @fileoverview 知识库线形响应转换与兼容语义测试。 */
import type {
  KnowledgeBase as KnowledgeBaseWire,
  KnowledgeCapability as KnowledgeCapabilityWire,
  KnowledgeDocument as KnowledgeDocumentWire,
  KnowledgeSearchResult as KnowledgeSearchResultWire,
  KnowledgeSource as KnowledgeSourceWire,
  KnowledgeUploadTicket as KnowledgeUploadTicketWire,
  KnowledgeVectorStatus,
} from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { TransportError } from '@/api/client'
import {
  toBase,
  toCapability,
  toDocument,
  toSearchResult,
  toSource,
  toUploadTicket,
} from '@/api/knowledgeWire'

/**
 * 构造完整的知识库线形测试数据。
 * @param over 需要覆盖的字段
 */
function baseWire(over: Partial<KnowledgeBaseWire> = {}): KnowledgeBaseWire {
  return {
    id: 'b1',
    name: '规程',
    description: '',
    retrieval_strategy: 'hybrid',
    embedding_model: 'text-embedding-3-small',
    dimensions: 4,
    owner_id: 'u1',
    document_count: 3,
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造完整的来源线形测试数据。
 * @param over 需要覆盖的字段
 */
function sourceWire(
  over: Partial<KnowledgeSourceWire> = {},
): KnowledgeSourceWire {
  return {
    id: 's1',
    base_id: 'b1',
    kind: 'platform',
    name: '台账',
    config: { path: '/api/v1/platform/tables' },
    last_synced_at: null,
    last_error: '',
    created_at: '2026-09-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造完整的文档线形测试数据。
 * @param over 需要覆盖的字段
 */
function documentWire(
  over: Partial<KnowledgeDocumentWire> = {},
): KnowledgeDocumentWire {
  return {
    id: 'd1',
    base_id: 'b1',
    source_id: 's1',
    title: '一号机组.docx',
    media_type:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    byte_size: 2048,
    status: 'ready',
    failure_reason: '',
    chunk_count: 12,
    has_raw: true,
    created_at: '2026-09-01T00:00:00.000Z',
    ready_at: '2026-09-01T00:01:00.000Z',
    ...over,
  }
}

/**
 * 构造完整的检索结果线形测试数据。
 * @param over 需要覆盖的字段
 */
function searchWire(
  over: Partial<KnowledgeSearchResultWire> = {},
): KnowledgeSearchResultWire {
  return {
    hits: [
      {
        chunk_id: 'c1',
        document_id: 'd1',
        document_title: '一号机组.xlsx',
        locator: {
          page: null,
          page_end: null,
          sheet: '1月',
          row: 3,
          path: [],
          label: '1月 · 第 3 行',
        },
        heading_path: '运行 > 参数',
        text: '主蒸汽压力',
        score: 0.87,
        why: '关键词命中',
      },
    ],
    strategy: 'hybrid',
    rounds: 1,
    is_complete: true,
    note: '',
    ...over,
  }
}

/**
 * 构造完整的直传凭证线形测试数据。
 * @param over 需要覆盖的字段
 */
function ticketWire(
  over: Partial<KnowledgeUploadTicketWire> = {},
): KnowledgeUploadTicketWire {
  return {
    document_id: 'd1',
    url: '/oss/',
    fields: { key: 'staging/kb/d1', policy: 'p' },
    object_key: 'staging/kb/d1',
    expires_seconds: 900,
    ...over,
  }
}

/**
 * 构造完整的知识库能力线形测试数据。
 * @param over 需要覆盖的字段
 */
function capabilityWire(
  over: Partial<KnowledgeCapabilityWire> = {},
): KnowledgeCapabilityWire {
  return {
    is_embedding_enabled: true,
    is_model_enabled: true,
    is_asr_enabled: false,
    strategies: ['naive', 'hybrid'],
    ready_strategies: ['naive'],
    source_kinds: ['upload', 'platform'],
    accepted_suffixes: ['.md', '.docx'],
    parsing: {
      local_backends: ['markitdown'],
      external_backends: [],
      reason: '',
    },
    index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
    rerank: { is_enabled: false, model: '', reason: '' },
    ...over,
  }
}

/** 知识库数据转换测试。 */
describe('知识库的线形映射', () => {
  /** 验证向量状态字段在缺省、已知与未知取值下的转换结果。 */
  it('向量状态来自服务端，保留旧服务缺字段与未知状态的区别', () => {
    const base = baseWire()
    expect(toBase(base).vectorStatus).toBeUndefined()
    expect(
      toBase(baseWire({ vector_status: 'space_mismatch' })).vectorStatus,
    ).toBe('space_mismatch')
    expect(
      toBase(
        baseWire({
          vector_status: 'future_state' as KnowledgeVectorStatus,
        }),
      ).vectorStatus,
    ).toBe('unknown')
  })

  /** 验证空描述、嵌入模型名称与未建索引字段的转换。 */
  it('库的空描述与未建索引分别落成空串与 null', () => {
    const emptyModel = toBase(
      baseWire({
        name: '手册',
        retrieval_strategy: 'naive',
        embedding_model: '',
        dimensions: null,
        document_count: 0,
      }),
    )
    const nullModel = toBase(baseWire({ embedding_model: null }))
    const withModel = toBase(baseWire())

    expect(emptyModel.description).toBe('')
    expect(emptyModel.embeddingModel).toBeNull()
    expect(emptyModel.dimensions).toBeNull()
    expect(emptyModel.documentCount).toBe(0)
    expect(nullModel.embeddingModel).toBeNull()
    expect(withModel.embeddingModel).toBe('text-embedding-3-small')
  })

  /** 验证未知检索策略触发异常。 */
  it('认不出的检索策略直接拒，不静默回落', () => {
    expect(() => toBase(baseWire({ retrieval_strategy: 'graphrag' }))).toThrow(
      TransportError,
    )
  })

  /** 验证未知文档状态映射为待处理状态。 */
  it('认不出的文档状态当成待处理，绝不当成已就绪', () => {
    expect(toDocument(documentWire({ status: 'transmogrifying' })).status).toBe(
      'pending',
    )
    expect(toDocument(documentWire({ status: 'failed' })).status).toBe('failed')
  })

  /** 验证检索命中的位置文案与分值转换。 */
  it('召回的位置取自 locator.label，前端不再拼一份', () => {
    const made = toSearchResult(searchWire())

    expect(made.hits[0]).toEqual({
      chunkId: 'c1',
      documentTitle: '一号机组.xlsx',
      where: '1月 · 第 3 行',
      headingPath: '运行 > 参数',
      text: '主蒸汽压力',
      score: 0.87,
      why: '关键词命中',
    })
    expect(made.strategy).toBe('hybrid')
    expect(made.note).toBe('')
  })

  /** 验证直传凭证字段映射到小驼峰结构。 */
  it('直传凭证保留凭证标识、地址与表单字段', () => {
    const made = toUploadTicket(ticketWire())

    expect(made).toEqual({
      documentId: 'd1',
      url: '/oss/',
      fields: { key: 'staging/kb/d1', policy: 'p' },
      expiresSeconds: 900,
    })
  })

  /** 验证能力响应中元数据编辑开关、索引档与重排档的转换。 */
  it('能力响应保留元数据编辑可选兼容及索引与重排档状态', () => {
    const withoutMetadata = toCapability(
      capabilityWire({
        is_embedding_enabled: false,
        index: {
          vector: 'pgvector',
          keyword: 'trgm',
          reason: '向量维数对不上',
        },
        rerank: { is_enabled: true, model: 'bge-reranker', reason: '' },
      }),
    )
    const withMetadata = toCapability(
      capabilityWire({ supports_base_metadata: true }),
    )

    expect(withoutMetadata.supportsBaseMetadata).toBe(false)
    expect(withoutMetadata.isEmbeddingEnabled).toBe(false)
    expect(withoutMetadata.isModelEnabled).toBe(true)
    expect(withoutMetadata.isAsrEnabled).toBe(false)
    expect(withoutMetadata.strategies).toEqual(['naive', 'hybrid'])
    expect(withoutMetadata.acceptedSuffixes).toEqual(['.md', '.docx'])
    expect(withoutMetadata.index.reason).toBe('向量维数对不上')
    expect(withoutMetadata.rerank).toEqual({
      isEnabled: true,
      model: 'bge-reranker',
      reason: '',
    })
    expect(withMetadata.supportsBaseMetadata).toBe(true)
  })

  /** 验证实时卡片上限仅保留正整数值。 */
  it('实时卡片上限仅保留正整数，缺省、0 或非法值不透传', () => {
    expect(
      toCapability(capabilityWire()).chatMaxActiveLiveCards,
    ).toBeUndefined()
    expect(
      toCapability(capabilityWire({ chat_max_active_live_cards: 12 }))
        .chatMaxActiveLiveCards,
    ).toBe(12)
    expect(
      toCapability(capabilityWire({ chat_max_active_live_cards: 0 }))
        .chatMaxActiveLiveCards,
    ).toBeUndefined()
    expect(
      toCapability(capabilityWire({ chat_max_active_live_cards: -3 }))
        .chatMaxActiveLiveCards,
    ).toBeUndefined()
    expect(
      toCapability(capabilityWire({ chat_max_active_live_cards: 2.5 }))
        .chatMaxActiveLiveCards,
    ).toBeUndefined()
  })

  /** 验证来源的可选身份编辑标记、未同步时间与失败原因转换。 */
  it('来源保留 canChangeIdentity 可选兼容及未同步与失败原因状态', () => {
    const legacy = toSource(sourceWire())
    const editable = toSource(
      sourceWire({
        can_change_identity: true,
        last_synced_at: '2026-09-02T00:00:00.000Z',
        last_error: 'timeout',
      }),
    )

    expect(legacy.canChangeIdentity).toBeUndefined()
    expect(legacy.lastSyncedAt).toBeNull()
    expect(legacy.lastError).toBe('')
    expect(editable.canChangeIdentity).toBe(true)
    expect(editable.lastSyncedAt).toBe('2026-09-02T00:00:00.000Z')
    expect(editable.lastError).toBe('timeout')
  })
})
