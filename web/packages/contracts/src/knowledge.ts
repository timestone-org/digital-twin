/** @fileoverview 知识库、来源、文档、检索问答与知识库对话的对外契约。 */
import { ERROR_CODES } from './envelope'
import type { KnowledgeVectorStatus } from './knowledgeEmbedding'

// 支持的知识库检索策略
export const KNOWLEDGE_STRATEGIES = ['naive', 'hybrid', 'agentic'] as const

/** 知识库检索策略。 */
export type KnowledgeStrategy = (typeof KNOWLEDGE_STRATEGIES)[number]

// 知识来源类型
export const KNOWLEDGE_SOURCE_KINDS = ['upload', 'platform'] as const

// 文档摄取状态列表
export const KNOWLEDGE_DOCUMENT_STATUSES = [
  'pending',
  'parsing',
  'chunking',
  'embedding',
  'indexing',
  'ready',
  'failed',
] as const

/** 文档摄取状态。 */
export type KnowledgeDocumentStatus =
  (typeof KNOWLEDGE_DOCUMENT_STATUSES)[number]

// 向量检索后端通道
export const KNOWLEDGE_VECTOR_LANES = ['pgvector'] as const

/** 向量检索通道。 */
export type KnowledgeVectorLane = (typeof KNOWLEDGE_VECTOR_LANES)[number]

// 关键词检索后端通道
export const KNOWLEDGE_KEYWORD_LANES = ['trgm'] as const

/** 关键词检索通道。 */
export type KnowledgeKeywordLane = (typeof KNOWLEDGE_KEYWORD_LANES)[number]

/** 检索索引能力及异常原因。 */
export interface KnowledgeIndexCapability {
  vector: string
  keyword: string
  /** 当前异常原因；正常时为空串。 */
  reason: string
}

/** 文档解析后端能力信息。 */
export interface KnowledgeParsingCapability {
  /** 可用的本地解析后端列表。 */
  local_backends: string[]
  /** 已接入的外部解析服务列表。 */
  external_backends: string[]
  /** 外部解析不可用原因；正常时为空串。 */
  reason: string
}

/** 检索重排能力状态。 */
export interface KnowledgeRerankCapability {
  is_enabled: boolean
  /** 当前使用的重排模型名；未启用时为空串。 */
  model: string
  /** 未启用原因；正常时为空串。 */
  reason: string
}

/** 知识库服务的当前能力声明。 */
export interface KnowledgeCapability {
  supports_base_metadata?: boolean
  /** 是否已启用嵌入模型能力。 */
  is_embedding_enabled: boolean
  /** 是否已启用对话模型能力。 */
  is_model_enabled: boolean
  /** 是否已启用语音输入能力。 */
  is_asr_enabled: boolean
  chat_max_active_live_cards?: number
  strategies: string[]
  ready_strategies: string[]
  source_kinds: string[]
  /** 支持上传的文件后缀列表。 */
  accepted_suffixes: string[]
  parsing: KnowledgeParsingCapability
  index: KnowledgeIndexCapability
  rerank: KnowledgeRerankCapability
}

/** 更新知识库名称或描述的请求参数。 */
export interface KnowledgeBaseMetadataPatch {
  name?: string
  description?: string
}

/** 知识库实体信息。 */
export interface KnowledgeBase {
  id: string
  name: string
  description: string
  retrieval_strategy: string
  /** 当前索引使用的嵌入模型名；未配置时为空。 */
  embedding_model: string | null
  dimensions: number | null
  vector_status?: KnowledgeVectorStatus
  owner_id: string
  document_count: number
  created_at: string
  updated_at: string
}

/** 知识库来源配置记录。 */
export interface KnowledgeSource {
  can_change_identity?: boolean
  id: string
  base_id: string
  kind: string
  name: string
  config: Record<string, unknown>
  last_synced_at: string | null
  /** 最近一次同步失败原因。 */
  last_error: string
  created_at: string
}

/** 平台来源配置修改字段。 */
export interface KnowledgePlatformSourcePatch {
  path?: string
  id_field?: string
  title_field?: string
  page_param?: string
  size_param?: string
}

/** 修改来源名称或平台配置的请求参数。 */
export interface KnowledgeSourceMetadataPatch {
  name?: string
  config?: KnowledgePlatformSourcePatch
}

/** 知识库文档记录。 */
export interface KnowledgeDocument {
  id: string
  base_id: string
  source_id: string
  title: string
  media_type: string
  byte_size: number
  /** 文档摄取状态。 */
  status: string
  /** 摄取失败原因。 */
  failure_reason: string
  chunk_count: number
  /** 是否存在可预览或下载的原件。 */
  has_raw: boolean
  created_at: string
  ready_at: string | null
}

/** 文件直传凭证与表单字段。 */
export interface KnowledgeUploadTicket {
  document_id: string
  url: string
  fields: Record<string, string>
  object_key: string
  expires_seconds: number
}

/** 召回片段在原件中的位置信息。 */
export interface KnowledgeLocator {
  /** 起始页码。 */
  page: number | null
  /** 结束页码；同页时为空。 */
  page_end: number | null
  sheet: string
  row: number | null
  path: string[]
  /** 面向展示的位置描述。 */
  label: string
}

/** 单条检索召回命中。 */
export interface KnowledgeHit {
  /** 命中的分块标识。 */
  chunk_id: string
  document_id: string
  document_title: string
  text: string
  heading_path: string
  locator: KnowledgeLocator
  score: number
  /** 命中排名依据说明。 */
  why: string
}

/** 单次知识库检索结果。 */
export interface KnowledgeSearchResult {
  hits: KnowledgeHit[]
  strategy: string
  rounds: number
  /** 是否已完成全部检索轮次。 */
  is_complete: boolean
  /** 检索状态或降级说明。 */
  note: string
}

/** 单次知识库问答结果。 */
export interface KnowledgeAnswer {
  /** 带引用角标的回答正文。 */
  answer: string
  /** 按角标顺序排列的引用片段列表。 */
  citations: KnowledgeHit[]
  strategy: string
  rounds: number
  /** 是否已完成全部检索轮次。 */
  is_complete: boolean
  note: string
}

/** 知识来源同步执行结果。 */
export interface KnowledgeSyncResult {
  registered: number
  /** 因内容重复而跳过的条数。 */
  skipped: number
  /** 是否仍有待拉取的数据。 */
  has_more: boolean
}

/** 知识库对话回合中的单个执行步骤。 */
export interface KnowledgeChatStep {
  id: string
  message_id: string
  seq: number
  kind: string
  name: string
  state: string
  input_json: Record<string, unknown> | null
  output_json: Record<string, unknown> | null
  error: string | null
  started_at: string | null
  ended_at: string | null
  created_at: string
}

/** 知识库对话中的单条消息。 */
export interface KnowledgeChatMessage {
  id: string
  session_id: string
  seq: number
  role: string
  content_json: Record<string, unknown>
  usage_json: Record<string, unknown> | null
  steps: KnowledgeChatStep[]
  /** 本条消息实际引用的依据列表。 */
  citations: KnowledgeCitation[]
  created_at: string
}

/** 对话检索范围中的单个知识库项。 */
export interface KnowledgeChatScopeBase {
  base_id: string
  /** 知识库名称；库已删除时为空串。 */
  name: string
  is_missing: boolean
}

/** 知识库对话会话摘要。 */
export interface KnowledgeChatSession {
  id: string
  user_id: string
  title: string
  /** 限定检索的知识库列表；为空表示全部知识库。 */
  base_scope: KnowledgeChatScopeBase[] | null
  is_archived: boolean
  /** 会话乐观锁版本号。 */
  row_version: number
  /** 最近一次失败原因。 */
  last_error: string | null
  created_at: string
  updated_at: string
}

/** 知识库对话详情，含完整消息列表。 */
export interface KnowledgeChatSessionDetail extends KnowledgeChatSession {
  messages: KnowledgeChatMessage[]
}

/** 更新知识库对话标题、归档状态或检索范围的入参。 */
export interface KnowledgeChatSessionPatch {
  title?: string
  is_archived?: boolean
  base_scope_ids?: string[] | null
  expected_version?: number
}

/** 客户端工具执行后回传的结果。 */
export interface KnowledgeChatToolResult {
  call_id: string
  output?: unknown
  error?: string | null
}

/** 推进知识库对话回合的请求参数。 */
export interface KnowledgeChatAdvanceIn {
  reasoning_effort?: KnowledgeChatReasoningEffort | null
  user_text?: string | null
  tool_results?: KnowledgeChatToolResult[]
  client_tools?: string[]
}

/** 知识库对话推理力度档位。 */
export type KnowledgeReasoningEffort = 'low' | 'medium' | 'high'

/** 知识库对话请求可选的推理力度档位，包含关闭思考模式。 */
export type KnowledgeChatReasoningEffort = 'none' | KnowledgeReasoningEffort

export const KNOWLEDGE_CHAT_CONFLICT_CODE = ERROR_CODES.knowledgeChatConflict // 对话版本冲突错误码

/** 引用依据附带的图表元信息。 */
export interface KnowledgeCitedFigure {
  id: string
  caption: string
  page: number | null
}

/** 回答中实际引用的依据条目。 */
export interface KnowledgeCitation {
  /** 对应回答正文中的引用角标。 */
  marker: string
  chunk_id: string
  document_id: string
  document_title: string
  base_name: string
  heading_path: string
  /** 面向展示的来源位置说明。 */
  where: string
  page: number | null
  page_end: number | null
  text: string
  figures: KnowledgeCitedFigure[]
}
