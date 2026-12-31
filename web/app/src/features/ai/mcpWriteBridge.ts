/** @fileoverview MCP 写操作确认桥，协调服务端准备票据、用户确认与执行回执。 */
import type { AssistantMcpWritePrepare, AssistantToolCall } from '@dt/contracts'

import { decideMcpWrite, prepareMcpWrite } from '@/api/assistant'
import {
  ActualToolReceiptError,
  CancelledToolReceipt,
  ToolReceiptUnavailableError,
} from './toolReceipts'

/** 写确认界面的交互句柄。 */
export interface McpWritePresentation {
  decision: Promise<boolean>
  complete: (error: string | null) => void
}

/** 展示写操作确认并收集用户决定的处理函数。 */
export type McpWriteConfirmHandler = (
  request: AssistantMcpWritePrepare,
  signal?: AbortSignal,
) => McpWritePresentation

let handler: McpWriteConfirmHandler | null = null

/**
 * 注册全局 MCP 写确认处理函数。
 * @param next 确认处理函数
 */
export function setMcpWriteConfirmHandler(next: McpWriteConfirmHandler): void {
  handler = next
}

/**
 * 注销指定的 MCP 写确认处理函数。
 * @param given 已注册的处理函数
 */
export function clearMcpWriteConfirmHandler(
  given: McpWriteConfirmHandler,
): void {
  if (handler === given) handler = null
}

/**
 * 发起 MCP 写操作确认并返回服务端回执。
 * @param sessionId 会话 ID
 * @param call 待执行的工具调用
 * @param signal 可选的中止信号
 */
export async function runMcpWrite(
  sessionId: string,
  call: AssistantToolCall,
  signal?: AbortSignal,
): Promise<unknown> {
  const prepared = await prepareWrite(sessionId, call.call_id)
  if (prepared.call_id !== call.call_id || prepared.tool_name !== call.name) {
    await finishWrite(
      sessionId,
      { ...prepared, call_id: call.call_id },
      false,
      null,
    )
    throw new ToolReceiptUnavailableError(
      '服务端确认内容与待执行调用不匹配，操作未获确认；请核查历史',
    )
  }
  const presentation =
    signal?.aborted === true ? null : (handler?.(prepared, signal) ?? null)
  const confirmed = (await presentation?.decision) === true && !signal?.aborted
  return await finishWrite(sessionId, prepared, confirmed, presentation)
}

/**
 * 提交用户确认决定并处理服务端回执与界面状态。
 * @param sessionId 会话 ID
 * @param prepared 准备阶段的确认数据
 * @param confirmed 用户是否确认执行
 * @param presentation 确认界面句柄
 */
async function finishWrite(
  sessionId: string,
  prepared: AssistantMcpWritePrepare,
  confirmed: boolean,
  presentation: McpWritePresentation | null,
): Promise<unknown> {
  try {
    const result = await decideMcpWrite(sessionId, prepared.call_id, {
      ticket: prepared.ticket,
      confirm: confirmed,
    })
    if (result.call_id !== prepared.call_id) {
      throw new ToolReceiptUnavailableError(
        '执行回执与调用不匹配；请查看历史，不要重复执行',
      )
    }
    if (result.error !== null) throw new ActualToolReceiptError(result)
    presentation?.complete(null)
    return receiptOutput(result.output, confirmed)
  } catch (error) {
    const failure =
      error instanceof ActualToolReceiptError ||
      error instanceof ToolReceiptUnavailableError
        ? error
        : unavailable(error)
    presentation?.complete(
      failure instanceof ActualToolReceiptError && !confirmed
        ? null
        : failure.message,
    )
    throw failure
  }
}

/**
 * 按确认结果包装执行输出或取消标记。
 * @param output 服务端返回的原始输出
 * @param confirmed 用户是否确认执行
 */
function receiptOutput(output: unknown, confirmed: boolean): unknown {
  return confirmed ? output : new CancelledToolReceipt(output)
}

/**
 * 向服务端请求写操作确认准备信息。
 * @param sessionId 会话 ID
 * @param callId 工具调用 ID
 */
async function prepareWrite(
  sessionId: string,
  callId: string,
): Promise<AssistantMcpWritePrepare> {
  try {
    return await prepareMcpWrite(sessionId, callId)
  } catch (error) {
    throw unavailable(error)
  }
}

/**
 * 将未知异常转换为回执不可用错误。
 * @param error 捕获到的异常
 */
function unavailable(error: unknown): ToolReceiptUnavailableError {
  const reason = error instanceof Error ? error.message : '连接异常'
  return new ToolReceiptUnavailableError(
    `执行状态未确认（${reason}）；请查看历史，不会自动重试`,
  )
}
