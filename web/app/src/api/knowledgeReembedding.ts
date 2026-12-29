/** @fileoverview 知识库整库重嵌的预检、启动、进度与取消。 */
import type {
  KnowledgeReembeddingJob,
  KnowledgeReembeddingPreview,
  KnowledgeReembeddingStart,
  Page,
} from '@dt/contracts'
import { KNOWLEDGE_BASE_URL } from '@/config/app'
import { requestData } from './client'

/**
 * 构造指定知识库重嵌任务的接口路径。
 * @param baseId 知识库标识
 */
function jobs(baseId: string): string {
  return `/knowledge-bases/${encodeURIComponent(baseId)}/reembeddings`
}

/**
 * 预检指定知识库的整库重嵌工作量与可执行性。
 * @param baseId 知识库标识
 * @param signal 请求中止信号
 */
export function previewReembedding(
  baseId: string,
  signal: AbortSignal,
): Promise<KnowledgeReembeddingPreview> {
  return requestData<KnowledgeReembeddingPreview>(`${jobs(baseId)}:preview`, {
    baseUrl: KNOWLEDGE_BASE_URL,
    method: 'POST',
    body: {},
    signal,
  })
}

/**
 * 查询指定知识库最近一次重嵌任务。
 * @param baseId 知识库标识
 * @param signal 请求中止信号
 */
export async function latestReembedding(
  baseId: string,
  signal: AbortSignal,
): Promise<KnowledgeReembeddingJob | null> {
  const page = await requestData<Page<KnowledgeReembeddingJob>>(jobs(baseId), {
    baseUrl: KNOWLEDGE_BASE_URL,
    query: { page: 1, size: 1 },
    signal,
  })
  return page.items[0] ?? null
}

/**
 * 查询指定重嵌任务的当前状态与进度。
 * @param baseId 知识库标识
 * @param jobId 任务标识
 * @param signal 请求中止信号
 */
export function readReembedding(
  baseId: string,
  jobId: string,
  signal: AbortSignal,
): Promise<KnowledgeReembeddingJob> {
  return requestData<KnowledgeReembeddingJob>(
    `${jobs(baseId)}/${encodeURIComponent(jobId)}`,
    { baseUrl: KNOWLEDGE_BASE_URL, signal },
  )
}

/**
 * 启动指定知识库的整库重嵌任务。
 * @param baseId 知识库标识
 * @param body 启动请求参数
 * @param key 请求幂等键
 */
export function startReembedding(
  baseId: string,
  body: KnowledgeReembeddingStart,
  key: string,
): Promise<KnowledgeReembeddingJob> {
  return requestData<KnowledgeReembeddingJob>(jobs(baseId), {
    baseUrl: KNOWLEDGE_BASE_URL,
    method: 'POST',
    body,
    headers: { 'Idempotency-Key': key },
  })
}

/**
 * 取消指定的重嵌任务。
 * @param baseId 知识库标识
 * @param jobId 任务标识
 */
export function cancelReembedding(
  baseId: string,
  jobId: string,
): Promise<KnowledgeReembeddingJob> {
  return requestData<KnowledgeReembeddingJob>(
    `${jobs(baseId)}/${encodeURIComponent(jobId)}:cancel`,
    {
      baseUrl: KNOWLEDGE_BASE_URL,
      method: 'POST',
    },
  )
}
