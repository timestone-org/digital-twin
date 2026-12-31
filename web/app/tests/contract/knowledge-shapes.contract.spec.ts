/** @fileoverview 校验知识库前端契约类型、接口字段形状以及检索策略、来源种类和文档状态枚举与后端一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  KnowledgeAnswer,
  KnowledgeBase,
  KnowledgeBaseMetadataPatch,
  KnowledgeCapability,
  KnowledgeChatAdvanceIn,
  KnowledgeChatMessage,
  KnowledgeChatScopeBase,
  KnowledgeChatSession,
  KnowledgeChatSessionDetail,
  KnowledgeChatStep,
  KnowledgeChatToolResult,
  KnowledgeCitation,
  KnowledgeCitedFigure,
  KnowledgeDocument,
  KnowledgeHit,
  KnowledgeIndexCapability,
  KnowledgeRerankCapability,
  KnowledgeLocator,
  KnowledgeParsingCapability,
  KnowledgeSearchResult,
  KnowledgeSource,
  KnowledgePlatformSourcePatch,
  KnowledgeSourceMetadataPatch,
  KnowledgeSyncResult,
  KnowledgeUploadTicket,
} from '@dt/contracts'
import {
  KNOWLEDGE_DOCUMENT_STATUSES,
  KNOWLEDGE_KEYWORD_LANES,
  KNOWLEDGE_SOURCE_KINDS,
  KNOWLEDGE_STRATEGIES,
  KNOWLEDGE_VECTOR_LANES,
  KNOWLEDGE_VECTOR_STATUSES,
} from '@dt/contracts'
import { MAX_SCOPE_BASES } from '@/pages/KnowledgeChat/scripts/chatScope'

/** OpenAPI 模式对象的最小结构定义。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 后端服务目录路径
const SERVICES_DIR = join(process.cwd(), '..', 'server', 'services')
// 知识库服务 OpenAPI 规范文件路径
const SPEC_PATH = join(SERVICES_DIR, 'ai-server', 'knowledge', 'openapi.json')

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
  components: { schemas: Record<string, OpenApiSchema> }
}
const schemas = spec.components.schemas

/** 提取对象类型的全部键名并映射为必选标记。 */
type Keys<T> = Record<keyof T, true>

// 知识库 OpenAPI 模式名称与前端契约字段集合的对照表
const SHAPES: Record<string, Record<string, true>> = {
  CapabilityOut: {
    supports_base_metadata: true,
    is_embedding_enabled: true,
    is_model_enabled: true,
    is_asr_enabled: true,
    chat_max_active_live_cards: true,
    strategies: true,
    ready_strategies: true,
    source_kinds: true,
    accepted_suffixes: true,
    parsing: true,
    index: true,
    rerank: true,
  } satisfies Keys<KnowledgeCapability>,

  ParsingCapabilityOut: {
    local_backends: true,
    external_backends: true,
    reason: true,
  } satisfies Keys<KnowledgeParsingCapability>,

  IndexCapabilityOut: {
    vector: true,
    keyword: true,
    reason: true,
  } satisfies Keys<KnowledgeIndexCapability>,

  RerankCapabilityOut: {
    is_enabled: true,
    model: true,
    reason: true,
  } satisfies Keys<KnowledgeRerankCapability>,

  KnowledgeBaseMetadataIn: {
    name: true,
    description: true,
  } satisfies Keys<KnowledgeBaseMetadataPatch>,

  KnowledgeBaseOut: {
    id: true,
    name: true,
    description: true,
    retrieval_strategy: true,
    embedding_model: true,
    dimensions: true,
    vector_status: true,
    owner_id: true,
    document_count: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<KnowledgeBase>,

  SourceMetadataIn: {
    name: true,
    config: true,
  } satisfies Keys<KnowledgeSourceMetadataPatch>,
  PlatformSourcePatch: {
    path: true,
    id_field: true,
    title_field: true,
    page_param: true,
    size_param: true,
  } satisfies Keys<KnowledgePlatformSourcePatch>,

  SourceOut: {
    can_change_identity: true,
    id: true,
    base_id: true,
    kind: true,
    name: true,
    config: true,
    last_synced_at: true,
    last_error: true,
    created_at: true,
  } satisfies Keys<KnowledgeSource>,

  DocumentOut: {
    id: true,
    base_id: true,
    source_id: true,
    title: true,
    media_type: true,
    byte_size: true,
    status: true,
    failure_reason: true,
    chunk_count: true,
    has_raw: true,
    created_at: true,
    ready_at: true,
  } satisfies Keys<KnowledgeDocument>,

  UploadTicketOut: {
    document_id: true,
    url: true,
    fields: true,
    object_key: true,
    expires_seconds: true,
  } satisfies Keys<KnowledgeUploadTicket>,

  LocatorOut: {
    page: true,
    page_end: true,
    sheet: true,
    row: true,
    path: true,
    label: true,
  } satisfies Keys<KnowledgeLocator>,

  HitOut: {
    chunk_id: true,
    document_id: true,
    document_title: true,
    text: true,
    heading_path: true,
    locator: true,
    score: true,
    why: true,
  } satisfies Keys<KnowledgeHit>,

  SearchOut: {
    hits: true,
    strategy: true,
    rounds: true,
    is_complete: true,
    note: true,
  } satisfies Keys<KnowledgeSearchResult>,

  AskOut: {
    answer: true,
    citations: true,
    strategy: true,
    rounds: true,
    is_complete: true,
    note: true,
  } satisfies Keys<KnowledgeAnswer>,

  SyncOut: {
    registered: true,
    skipped: true,
    has_more: true,
  } satisfies Keys<KnowledgeSyncResult>,
  ChatStepOut: {
    id: true,
    message_id: true,
    seq: true,
    kind: true,
    name: true,
    state: true,
    input_json: true,
    output_json: true,
    error: true,
    started_at: true,
    ended_at: true,
    created_at: true,
  } satisfies Keys<KnowledgeChatStep>,
  ChatMessageOut: {
    id: true,
    session_id: true,
    seq: true,
    role: true,
    content_json: true,
    usage_json: true,
    steps: true,
    citations: true,
    created_at: true,
  } satisfies Keys<KnowledgeChatMessage>,
  ChatCitationOut: {
    marker: true,
    chunk_id: true,
    document_id: true,
    document_title: true,
    base_name: true,
    heading_path: true,
    where: true,
    page: true,
    page_end: true,
    text: true,
    figures: true,
  } satisfies Keys<KnowledgeCitation>,
  ChatCitationFigureOut: {
    id: true,
    caption: true,
    page: true,
  } satisfies Keys<KnowledgeCitedFigure>,
  ChatScopeBaseOut: {
    base_id: true,
    name: true,
    is_missing: true,
  } satisfies Keys<KnowledgeChatScopeBase>,
  ChatSessionOut: {
    id: true,
    user_id: true,
    title: true,
    base_scope: true,
    is_archived: true,
    row_version: true,
    last_error: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<KnowledgeChatSession>,
  ChatSessionDetailOut: {
    id: true,
    user_id: true,
    title: true,
    base_scope: true,
    is_archived: true,
    row_version: true,
    last_error: true,
    created_at: true,
    updated_at: true,
    messages: true,
  } satisfies Keys<KnowledgeChatSessionDetail>,
  ToolResultIn: {
    call_id: true,
    output: true,
    error: true,
  } satisfies Keys<KnowledgeChatToolResult>,
  ChatAdvanceIn: {
    reasoning_effort: true,
    user_text: true,
    tool_results: true,
    client_tools: true,
  } satisfies Keys<KnowledgeChatAdvanceIn>,
}

/**
 * 读取指定后端文件中命名常量元组内的字面量列表。
 *
 * @param path 相对服务目录的文件路径。
 * @param name 后端常量名。
 */
function literalsOf(path: string, name: string): string[] {
  const text = readFileSync(join(SERVICES_DIR, path), 'utf8')
  const block = new RegExp(`${name}\\s*=\\s*\\(([^)]*)\\)`).exec(text)
  const body = block?.[1]
  if (body === undefined) {
    throw new Error(`没找到 ${name}，后端可能改了名字`)
  }
  const found = [...body.matchAll(/"([a-z_]+)"/g)].flatMap((one) =>
    one[1] === undefined ? [] : [one[1]],
  )
  if (found.length === 0) {
    throw new Error(`${name} 里一个字面量都没有，正则多半过期了`)
  }
  return found
}

// 知识库后端模型目录路径
const MODELS = join(
  'ai-server',
  'src',
  'knowledge_server',
  'apps',
  'knowledge',
  'models',
)

/** 校验知识库数据结构与枚举集合同后端一致。 */
describe('知识库线形与 openapi 一致', () => {
  /** 验证各知识库契约对象的字段集合与后端模式完全对齐。 */
  it.each(Object.keys(SHAPES))('%s 的字段集合逐字对齐', (name) => {
    const schema = schemas[name]
    const expected = SHAPES[name]
    expect(schema, `openapi 里没有 ${name}`).toBeDefined()
    expect(expected, `SHAPES 里没有 ${name}`).toBeDefined()
    expect(Object.keys(schema?.properties ?? {}).sort()).toEqual(
      Object.keys(expected ?? {}).sort(),
    )
  })

  /** 验证前后端检索策略枚举一致。 */
  it('检索策略两侧逐字一致', () => {
    expect(literalsOf(join(MODELS, 'knowledge_base.py'), 'STRATEGIES')).toEqual(
      [...KNOWLEDGE_STRATEGIES],
    )
  })

  /** 验证前后端来源种类枚举一致。 */
  it('来源种类两侧逐字一致', () => {
    expect(literalsOf(join(MODELS, 'source.py'), 'KINDS')).toEqual([
      ...KNOWLEDGE_SOURCE_KINDS,
    ])
  })

  /** 验证前后端文档状态枚举一致。 */
  it('文档状态两侧逐字一致', () => {
    expect(literalsOf(join(MODELS, 'document.py'), 'STATUSES')).toEqual([
      ...KNOWLEDGE_DOCUMENT_STATUSES,
    ])
  })

  /** 验证向量与关键词两路索引档位名称互不冲突。 */
  it('两路索引的档位名互不重复', () => {
    const names = [...KNOWLEDGE_VECTOR_LANES, ...KNOWLEDGE_KEYWORD_LANES]
    expect(new Set(names).size).toBe(names.length)
  })
})

/** 验证知识库响应中的向量状态枚举与默认值符合 OpenAPI 定义。 */
it('知识库报告完整的已发布向量状态，各状态与服务 OpenAPI 相符', () => {
  const fields = schemas['KnowledgeBaseOut']?.properties
  expect(fields?.['vector_status']).toMatchObject({
    type: 'string',
    default: 'unindexed',
    enum: [...KNOWLEDGE_VECTOR_STATUSES],
  })
})

/**
 * 提取 OpenAPI 属性中数组分支声明的最大元素数量。
 * @param schemaName OpenAPI 模式名
 * @param propertyName 属性名
 */
function arrayMaxItemsOf(schemaName: string, propertyName: string): unknown {
  const property = schemas[schemaName]?.properties?.[propertyName] as
    | { maxItems?: unknown; anyOf?: { type?: string; maxItems?: unknown }[] }
    | undefined
  if (property?.maxItems !== undefined) return property.maxItems
  return property?.anyOf?.find((branch) => branch.type === 'array')?.maxItems
}

/** 验证前端对话检索范围知识库上限与后端 OpenAPI 约束一致。 */
it('对话检索范围的最大知识库数量与 OpenAPI 声明一致', () => {
  expect(arrayMaxItemsOf('ChatSessionCreateIn', 'base_scope_ids')).toBe(
    MAX_SCOPE_BASES,
  )
  expect(arrayMaxItemsOf('ChatSessionUpdateIn', 'base_scope_ids')).toBe(
    MAX_SCOPE_BASES,
  )
})
