/** @fileoverview AI 助手的会话、回合推进、附件解析与写操作确认接口封装。 */
import type {
  AssistantCapability,
  AssistantMcpWritePrepare,
  AssistantMcpWriteDecision,
  AssistantMcpWriteResult,
  AssistantParsedAttachment,
  AssistantSession,
  AssistantSessionDetail,
  AssistantSurfaceKind,
  AssistantToolResult,
  AssistantReceiptsAck,
  Page,
} from '@dt/contracts'

import { ASSISTANT_BASE_URL } from '@/config/app'
import { openStream, request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

/**
 * 为请求补充助手服务地址选项。
 * @param options 原始请求选项
 */
function onAssistant(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: ASSISTANT_BASE_URL }
}

const MCP_WRITE_TIMEOUT_MS = 45_000 // 写操作确认与执行请求超时毫秒数

/** 探测助手能力；探测失败时返回空值。 */
export async function probeCapability(): Promise<AssistantCapability | null> {
  try {
    return await requestData<AssistantCapability>(
      '/capabilities',
      onAssistant(),
    )
  } catch {
    return null
  }
}

/**
 * 列出指定界面的会话分页。
 * @param surfaceKind 助手所在界面类型
 * @param signal 请求中止信号
 */
export async function listSessions(
  surfaceKind: AssistantSurfaceKind,
  signal?: AbortSignal,
): Promise<Page<AssistantSession> | null> {
  return request<Page<AssistantSession>>(
    '/sessions',
    onAssistant({ query: { surface_kind: surfaceKind }, signal }),
  )
}

/**
 * 创建新的助手会话。
 * @param surfaceKind 助手所在界面类型
 * @param surfaceRef 关联业务对象标识
 * @param key 请求幂等键
 */
export async function createSession(
  surfaceKind: AssistantSurfaceKind,
  surfaceRef: string | null,
  key: string = newIdempotencyKey(),
): Promise<AssistantSession> {
  return requestData<AssistantSession>(
    '/sessions',
    onAssistant({
      method: 'POST',
      body: { surface_kind: surfaceKind, surface_ref: surfaceRef },
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/**
 * 读取指定会话的详情及消息步骤。
 * @param sessionId 会话标识
 * @param signal 请求中止信号
 */
export async function readSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<AssistantSessionDetail | null> {
  return request<AssistantSessionDetail>(
    `/sessions/${sessionId}`,
    onAssistant({ signal }),
  )
}

/**
 * 更新会话标题、归档状态或模型配置。
 * @param sessionId 会话标识
 * @param patch 需要更新的字段
 */
export async function patchSession(
  sessionId: string,
  patch: {
    title?: string
    is_archived?: boolean
    model_profile?: string
    reasoning_effort?: string
  },
): Promise<AssistantSession | null> {
  return request<AssistantSession>(
    `/sessions/${sessionId}`,
    onAssistant({ method: 'PATCH', body: patch }),
  )
}

/**
 * 归档指定会话。
 * @param sessionId 会话标识
 */
export async function archiveSession(
  sessionId: string,
): Promise<AssistantSession | null> {
  return request<AssistantSession>(
    `/sessions/${sessionId}`,
    onAssistant({ method: 'PATCH', body: { is_archived: true } }),
  )
}

/** 单次推进回合的请求载荷。 */
export interface AdvanceBody {
  surface_kind: AssistantSurfaceKind
  surface_label?: string
  surface_context?: Record<string, unknown>
  client_tools?: string[]
  user_text?: string
  user_images?: string[]
  tool_results?: AssistantToolResult[]
}

/**
 * 推进会话回合并返回事件流。
 * @param sessionId 会话标识
 * @param body 用户发言或工具回执载荷
 * @param signal 请求中止信号
 */
export function advanceTurn(
  sessionId: string,
  body: AdvanceBody,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  return openStream(`/sessions/${sessionId}:advance`, {
    baseUrl: ASSISTANT_BASE_URL,
    body,
    signal,
  })
}

/**
 * 提交附件供服务端解析。
 * @param filename 原始文件名
 * @param contentBase64 编码后的文件内容
 */
export async function parseAttachment(
  filename: string,
  contentBase64: string,
): Promise<AssistantParsedAttachment> {
  return requestData<AssistantParsedAttachment>(
    '/attachments:parse',
    onAssistant({
      method: 'POST',
      body: { filename, content_base64: contentBase64 },
    }),
  )
}

/**
 * 保存客户端工具的实际执行回执，并核验全部调用均已确认。
 * @param sessionId 会话标识
 * @param results 工具执行结果列表
 */
export async function saveToolReceipts(
  sessionId: string,
  results: readonly AssistantToolResult[],
): Promise<void> {
  const ack = await requestData<AssistantReceiptsAck>(
    `/sessions/${sessionId}:receipts`,
    onAssistant({ method: 'POST', body: { tool_results: results } }),
  )
  const accepted = new Set(ack.accepted_call_ids)
  if (results.some((result) => !accepted.has(result.call_id))) {
    throw new Error('服务端未确认全部工具回执')
  }
}

/**
 * 获取已保存写操作调用的确认票据与展示内容。
 * @param sessionId 会话标识
 * @param callId 工具调用标识
 */
export async function prepareMcpWrite(
  sessionId: string,
  callId: string,
): Promise<AssistantMcpWritePrepare> {
  return requestData<AssistantMcpWritePrepare>(
    mcpWritePath(sessionId, callId, 'prepare'),
    onAssistant({ method: 'POST', body: {}, timeoutMs: MCP_WRITE_TIMEOUT_MS }),
  )
}

/**
 * 提交用户对写操作调用的确认或拒绝决定。
 * @param sessionId 会话标识
 * @param callId 工具调用标识
 * @param decision 确认票据与用户决定
 */
export async function decideMcpWrite(
  sessionId: string,
  callId: string,
  decision: AssistantMcpWriteDecision,
): Promise<AssistantMcpWriteResult> {
  return requestData<AssistantMcpWriteResult>(
    mcpWritePath(sessionId, callId, 'decide'),
    onAssistant({
      method: 'POST',
      body: { ticket: decision.ticket, confirm: decision.confirm },
      timeoutMs: MCP_WRITE_TIMEOUT_MS,
    }),
  )
}

/**
 * 构造写操作确认或决策的请求路径。
 * @param sessionId 会话标识
 * @param callId 工具调用标识
 * @param action 动作类型
 */
function mcpWritePath(
  sessionId: string,
  callId: string,
  action: 'prepare' | 'decide',
): string {
  return `/sessions/${encodeURIComponent(sessionId)}/mcp-writes/${encodeURIComponent(callId)}:${action}`
}
