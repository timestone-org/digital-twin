/** @fileoverview 知识库向量索引状态与重嵌入任务契约。 */
// 知识库向量索引状态列表
export const KNOWLEDGE_VECTOR_STATUSES = [
  'unindexed',
  'ready',
  'legacy_unverified',
  'model_unavailable',
  'space_mismatch',
] as const

/** 知识库向量索引状态。 */
export type KnowledgeVectorStatus = (typeof KNOWLEDGE_VECTOR_STATUSES)[number]

// 向量重嵌入任务状态列表
export const KNOWLEDGE_REEMBEDDING_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
] as const
/** 向量重嵌入任务状态。 */
export type KnowledgeReembeddingStatus =
  (typeof KNOWLEDGE_REEMBEDDING_STATUSES)[number]

/** 向量重嵌入任务预检结果。 */
export interface KnowledgeReembeddingPreview {
  target_model: string | null
  target_dimensions: number | null
  target_space_id: string | null
  content_revision: number
  total_documents: number
  total_chunks: number
  can_start: boolean
  note: string
}

/** 启动向量重嵌入任务的请求参数。 */
export interface KnowledgeReembeddingStart {
  target_space_id: string
  expected_revision: number
}

/** 向量重嵌入任务详情与进度。 */
export interface KnowledgeReembeddingJob {
  id: string
  base_id: string
  status: KnowledgeReembeddingStatus
  target_model: string
  target_dimensions: number
  total_chunks: number
  completed_chunks: number
  created_at: string
  finished_at: string | null
  error_message: string | null
}
