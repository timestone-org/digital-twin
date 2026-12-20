/** @fileoverview 知识库对话单回合执行入口，支持反问、引用提取与采集客户端工具调用。 */
import type {
  KnowledgeChatAdvanceIn,
  KnowledgeCitation,
  KnowledgeReasoningEffort,
} from '@dt/contracts'

import {
  BUILTIN_CLIENT_TOOLS,
  isBuiltinTool,
  runBuiltinTool,
} from '@/features/ai/builtinTools'
import { LIVE_TOOLS, runLiveTool } from './liveTools'
import { UnsupportedTool } from '@/features/ai/surfaces'
import { runLoop, type LoopSink } from '@/features/ai/turnLoop'

export type { LoopSink as KnowledgeRunnerSink } from '@/features/ai/turnLoop'

/** 推进一个回合，逐块交出事件流。 */
export type KnowledgeAdvanceStream = (
  sessionId: string,
  body: KnowledgeChatAdvanceIn,
  signal?: AbortSignal,
) => AsyncGenerator<string>

export const MAX_ROUNDS = 20 // 单回合客户端工具往返次数上限

/** 知识库单回合执行入参。 */
export interface KnowledgeRunnerInput {
  advance: KnowledgeAdvanceStream
  sessionId: string
  effort?: KnowledgeReasoningEffort | undefined
  userText: string
  signal?: AbortSignal | undefined
  onTitled?: ((title: string, rowVersion: number) => void) | undefined
  onCited?: ((items: readonly KnowledgeCitation[]) => void) | undefined
}

/**
 * 执行知识库对话单回合并将过程事件转发至接收器。
 * @param input 回合执行输入参数
 * @param sink 回合过程事件接收器
 */
export async function runKnowledgeTurn(
  input: KnowledgeRunnerInput,
  sink: LoopSink,
): Promise<void> {
  await runLoop<KnowledgeChatAdvanceIn>(
    {
      advance: input.advance,
      sessionId: input.sessionId,
      envelope: () => ({
        ...(input.effort === undefined
          ? {}
          : { reasoning_effort: input.effort }),
        client_tools: [...BUILTIN_CLIENT_TOOLS, ...LIVE_TOOLS],
      }),
      userText: input.userText,
      signal: input.signal,
      dispatch: (call) => dispatch(call, input.signal),
      maxRounds: MAX_ROUNDS,
      onFrame: (name, data) => {
        if (name === 'session_titled') titled(input, data)
        if (name === 'citations') cited(input, data)
      },
    },
    sink,
  )
}

/**
 * 解析会话标题事件帧并通知调用方。
 * @param input 回合执行输入参数
 * @param data 事件帧载荷数据
 */
function titled(input: KnowledgeRunnerInput, data: Record<string, unknown>) {
  const title = data.title
  const version = data.row_version
  if (typeof title !== 'string' || title === '') return
  input.onTitled?.(title, typeof version === 'number' ? version : 0)
}

/**
 * 解析资料引用事件帧并通知调用方。
 * @param input 回合执行输入参数
 * @param data 事件帧载荷数据
 */
function cited(input: KnowledgeRunnerInput, data: Record<string, unknown>) {
  const raw = data.items
  if (!Array.isArray(raw)) return
  const made = raw.filter(isCitation)
  if (made.length > 0) input.onCited?.(made)
}

/**
 * 校验未知对象是否满足知识库引用的必需字段结构。
 * @param one 待校验对象
 */
function isCitation(one: unknown): one is KnowledgeCitation {
  if (typeof one !== 'object' || one === null) return false
  const row: Record<string, unknown> = { ...one }
  return (
    typeof row.marker === 'string' &&
    typeof row.chunk_id === 'string' &&
    typeof row.document_title === 'string' &&
    typeof row.where === 'string'
  )
}

/**
 * 分发客户端工具调用至内建反问工具或采集只读工具。
 * @param call 工具调用请求
 * @param signal 请求取消信号
 */
async function dispatch(
  call: Parameters<typeof runBuiltinTool>[0],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (LIVE_TOOLS.some((name) => name === call.name))
    return runLiveTool(call, signal)
  if (isBuiltinTool(call.name)) return runBuiltinTool(call)
  throw new UnsupportedTool(call.name)
}
