/** @fileoverview 知识库响应数据转换与边界校验测试。 */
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

/** 知识库数据转换测试。 */
describe('知识库的窄化', () => {
  /** 验证向量状态字段在缺省、已知与未知取值下的转换结果。 */
  it('向量状态来自服务端，保留旧服务缺字段与未知状态的区别', () => {
    const base = {
      id: 'b1',
      name: '规程',
      retrieval_strategy: 'hybrid',
      dimensions: 4,
    }
    expect(toBase(base).vectorStatus).toBeUndefined()
    expect(
      toBase({ ...base, vector_status: 'space_mismatch' }).vectorStatus,
    ).toBe('space_mismatch')
    expect(
      toBase({ ...base, vector_status: 'future_state' }).vectorStatus,
    ).toBe('unknown')
  })

  /** 验证空描述与未建索引字段的默认转换。 */
  it('库的空描述与未建索引分别落成空串与 null', () => {
    const made = toBase({
      id: 'b1',
      name: '手册',
      retrieval_strategy: 'naive',
      embedding_model: '',
      dimensions: null,
    })

    expect(made.description).toBe('')
    expect(made.embeddingModel).toBeNull()
    expect(made.dimensions).toBeNull()
    expect(made.documentCount).toBe(0)
  })

  /** 验证未知检索策略触发异常。 */
  it('认不出的检索策略直接拒，不静默回落', () => {
    expect(() =>
      toBase({ id: 'b1', name: '手册', retrieval_strategy: 'graphrag' }),
    ).toThrow(TransportError)
  })

  /** 验证未知文档状态映射为待处理状态。 */
  it('认不出的文档状态当成待处理，绝不当成已就绪', () => {
    expect(toDocument({ id: 'd1', status: 'transmogrifying' }).status).toBe(
      'pending',
    )
    expect(toDocument({ id: 'd1', status: 'failed' }).status).toBe('failed')
  })

  /** 验证非对象响应抛出对应异常。 */
  it('不是对象的响应在这一层就说出来', () => {
    expect(() => toBase(null)).toThrow(/知识库/)
    expect(() => toSource([])).toThrow(/来源/)
    expect(() => toDocument('ok')).toThrow(/文档/)
    expect(() => toSearchResult(7)).toThrow(/检索/)
    expect(() => toUploadTicket(null)).toThrow(/直传凭证/)
    expect(() => toCapability(null)).toThrow(/能力/)
  })

  /** 验证检索命中的位置文案与分值转换。 */
  it('召回的位置取自 locator.label，前端不再拼一份', () => {
    const made = toSearchResult({
      hits: [
        {
          chunk_id: 'c1',
          document_title: '一号机组.xlsx',
          locator: { label: '1月 · 第 3 行' },
          heading_path: '运行 > 参数',
          text: '主蒸汽压力',
          score: 0.87,
          why: '关键词命中',
        },
      ],
      strategy: 'hybrid',
      note: '',
    })

    expect(made.hits[0]?.where).toBe('1月 · 第 3 行')
    expect(made.hits[0]?.score).toBeCloseTo(0.87)
  })

  /** 验证检索结果缺失位置信息时回退为空字符串。 */
  it('召回缺 locator 时位置是空串而不是崩', () => {
    const made = toSearchResult({ hits: [{ chunk_id: 'c1' }] })

    expect(made.hits[0]?.where).toBe('')
    expect(made.strategy).toBe('')
  })

  /** 验证直传凭证字段的字符串转换。 */
  it('直传凭证的字段逐个窄成字符串', () => {
    const made = toUploadTicket({
      document_id: 'd1',
      url: '/oss/',
      fields: { key: 'staging/kb/d1', 'x-amz-meta-n': 7 },
      expires_seconds: 900,
    })

    expect(made.fields.key).toBe('staging/kb/d1')
    expect(made.fields['x-amz-meta-n']).toBe('')
  })

  /** 验证能力响应中布尔开关与缺省字段的转换。 */
  it('能力里的开关只认真正的 true', () => {
    const made = toCapability({
      is_embedding_enabled: 'false',
      is_model_enabled: true,
      strategies: ['naive', 7, ''],
      ready_strategies: [],
      accepted_suffixes: ['.md', '.docx'],
      index: { vector: 'pgvector', keyword: 'trgm', reason: '向量维数对不上' },
    })

    expect(made.isEmbeddingEnabled).toBe(false)
    expect(made.isModelEnabled).toBe(true)
    expect(made.isAsrEnabled).toBe(false)
    expect(made.strategies).toEqual(['naive'])
    expect(made.acceptedSuffixes).toEqual(['.md', '.docx'])
    expect(made.index.reason).toBe('向量维数对不上')
  })

  /** 验证能力响应缺少索引信息时抛出异常。 */
  it('能力缺 index 那一格时在这一层就说出来', () => {
    expect(() => toCapability({ is_embedding_enabled: true })).toThrow(/索引档/)
  })

  /** 验证实时卡片上限仅保留正整数值。 */
  it('实时卡片上限仅保留正整数，0 或非法值不透传', () => {
    const base = {
      is_embedding_enabled: true,
      is_model_enabled: true,
      is_asr_enabled: false,
      index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
    }
    expect(
      toCapability({ ...base, chat_max_active_live_cards: 12 })
        .chatMaxActiveLiveCards,
    ).toBe(12)
    expect(
      toCapability({ ...base, chat_max_active_live_cards: 0 })
        .chatMaxActiveLiveCards,
    ).toBeUndefined()
    expect(
      toCapability({ ...base, chat_max_active_live_cards: -3 })
        .chatMaxActiveLiveCards,
    ).toBeUndefined()
    expect(
      toCapability({ ...base, chat_max_active_live_cards: 2.5 })
        .chatMaxActiveLiveCards,
    ).toBeUndefined()
  })

  /** 验证来源的未同步时间与失败原因缺省转换。 */
  it('来源的没同步过与失败原因分开表达', () => {
    const made = toSource({ id: 's1', base_id: 'b1', kind: 'platform' })

    expect(made.lastSyncedAt).toBeNull()
    expect(made.lastError).toBe('')
  })
})
