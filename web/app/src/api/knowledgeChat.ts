/** @fileoverview 知识库对话会话管理与回合事件流推进的接口封装。 */
import type {
  KnowledgeChatAdvanceIn,
  KnowledgeChatSession,
  KnowledgeChatSessionDetail,
  KnowledgeChatSessionPatch,
} from '@dt/contracts'

import { KNOWLEDGE_BASE_URL } from '@/config/app'
import { openStream, request, requestData } from './client'
import type { RequestOptions } from './client'

const SESSIONS = '/chat-sessions' // 知识库对话会话路径前缀

/**
 * 为请求补充知识库服务地址选项。
 * @param options 原始请求选项
 */
function onKnowledge(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: KNOWLEDGE_BASE_URL }
}

/** 包含条目数组的通用分页响应结构。 */
interface PageOf<T> {
  items: T[]
}

/**
 * 列出知识库对话会话。
 * @param isArchived 是否筛选已归档会话
 */
export async function listSessions(
  isArchived = false,
): Promise<KnowledgeChatSession[]> {
  const page = await requestData<PageOf<KnowledgeChatSession>>(
    SESSIONS,
    onKnowledge({
      query: { page: 1, size: 100, is_archived: String(isArchived) },
    }),
  )
  return page.items
}

/**
 * 新建知识库对话会话。
 * @param title 会话标题
 * @param baseScopeIds 检索知识库标识范围
 */
export async function createSession(
  title = '',
  baseScopeIds: string[] | null = null,
): Promise<KnowledgeChatSession> {
  const body: KnowledgeChatSessionPatch = { title }
  if (baseScopeIds !== null) body.base_scope_ids = baseScopeIds
  return requestData<KnowledgeChatSession>(
    SESSIONS,
    onKnowledge({ method: 'POST', body }),
  )
}

/**
 * 读取对话详情及消息步骤。
 * @param sessionId 会话标识
 * @param signal 请求中止信号
 */
export async function readSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<KnowledgeChatSessionDetail> {
  return requestData<KnowledgeChatSessionDetail>(
    `${SESSIONS}/${sessionId}`,
    onKnowledge({ signal }),
  )
}

/**
 * 重命名对话会话。
 * @param sessionId 会话标识
 * @param title 新标题
 */
export async function renameSession(
  sessionId: string,
  title: string,
): Promise<KnowledgeChatSession> {
  return requestData<KnowledgeChatSession>(
    `${SESSIONS}/${sessionId}`,
    onKnowledge({ method: 'PATCH', body: { title } }),
  )
}

/**
 * 修改对话会话的检索范围。
 * @param sessionId 会话标识
 * @param baseScopeIds 检索知识库标识范围
 * @param expectedVersion 当前会话行版本号
 */
export async function setSessionScope(
  sessionId: string,
  baseScopeIds: string[] | null,
  expectedVersion: number,
): Promise<KnowledgeChatSession> {
  return requestData<KnowledgeChatSession>(
    `${SESSIONS}/${sessionId}`,
    onKnowledge({
      method: 'PATCH',
      body: {
        base_scope_ids: baseScopeIds,
        expected_version: expectedVersion,
      } satisfies KnowledgeChatSessionPatch,
    }),
  )
}

/**
 * 归档指定对话会话并保留历史记录。
 * @param sessionId 会话标识
 */
export async function archiveSession(
  sessionId: string,
): Promise<KnowledgeChatSession> {
  return requestData<KnowledgeChatSession>(
    `${SESSIONS}/${sessionId}`,
    onKnowledge({ method: 'PATCH', body: { is_archived: true } }),
  )
}

/**
 * 删除指定对话会话及其消息步骤。
 * @param sessionId 会话标识
 */
export async function deleteSession(sessionId: string): Promise<void> {
  await request<unknown>(
    `${SESSIONS}/${sessionId}`,
    onKnowledge({ method: 'DELETE' }),
  )
}

/**
 * 推进对话回合并返回事件流。
 * @param sessionId 会话标识
 * @param body 回合推进请求体
 * @param signal 请求中止信号
 */
export function advanceTurn(
  sessionId: string,
  body: KnowledgeChatAdvanceIn,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  return openStream(`${SESSIONS}/${sessionId}:advance`, {
    baseUrl: KNOWLEDGE_BASE_URL,
    body,
    signal,
  })
}
