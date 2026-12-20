/** @fileoverview 知识库对话发送动作的创建与回合生命周期管理。 */
import type { Ref } from 'vue'

import {
  sealed,
  withCitations,
  withDelta,
  withReply,
  withSaid,
  withStep,
  type ChatEntry,
  type ConversationLog,
} from '@/features/ai/conversationLog'
import type { KnowledgeChatReasoningEffort } from '@dt/contracts'
import type { RunState } from '@/features/ai/conversationSender'
import {
  runKnowledgeTurn,
  type KnowledgeAdvanceStream,
  type KnowledgeRunnerSink,
} from './turnRunner'

/** 创建知识库发送动作所需的依赖集合。 */
export interface KnowledgeSenderParts {
  sessionId: () => string | null
  advance: KnowledgeAdvanceStream
  state: RunState
  isRunning: Ref<boolean>
  failedQuestion: Ref<ChatEntry | null>
  edit: (next: (given: ConversationLog) => ConversationLog) => void
  abort: () => void
  onTitled?: ((title: string, rowVersion: number) => void) | undefined
  onCompleted?: (() => void) | undefined
}

/**
 * 创建用于发起知识库对话回合的发送函数。
 * @param parts 发送流程所需的上下文依赖
 */
export function createKnowledgeSender(
  parts: KnowledgeSenderParts,
): (text: string, effort?: KnowledgeChatReasoningEffort) => Promise<void> {
  return async function send(
    text: string,
    effort?: KnowledgeChatReasoningEffort,
  ): Promise<void> {
    const id = parts.sessionId()
    if (id === null) {
      parts.edit((log) => withSaid(log, 'error', '请选择现有对话或新建对话。'))
      return
    }
    parts.abort()
    const controller = new AbortController()
    parts.state.running = controller
    parts.isRunning.value = true
    prepareQuestion(parts, text)
    const scoped = guardedParts(parts, controller)
    try {
      await runKnowledgeTurn(
        {
          advance: parts.advance,
          sessionId: id,
          userText: text,
          effort,
          signal: controller.signal,
          onTitled: scoped.onTitled,
          onCited: (items) => scoped.edit((log) => withCitations(log, items)),
        },
        sinkOf(scoped),
      )
    } catch (error) {
      if (!controller.signal.aborted) {
        parts.edit((log) => withSaid(log, 'error', reason(error)))
      }
    } finally {
      if (parts.state.running === controller) {
        parts.state.running = null
        parts.isRunning.value = false
      }
    }
  }
}

/**
 * 记录本轮提问条目，重试同一失败问题时复用原提问气泡。
 * @param parts 发送流程所需的上下文依赖
 * @param text 用户提问文本
 */
function prepareQuestion(parts: KnowledgeSenderParts, text: string): void {
  const failed = parts.failedQuestion.value
  if (failed?.text !== text) {
    parts.failedQuestion.value = null
    parts.edit((log) => withSaid(log, 'user', text))
    return
  }
  parts.edit((log) => {
    const at = log.entries.findIndex((entry) => entry.id === failed.id)
    if (at < 0) return withSaid(log, 'user', text)
    return {
      ...sealed(log),
      entries: log.entries.slice(0, at + 1),
      saidTextId: null,
    }
  })
}

/**
 * 构造接收回合事件并写入对话日志的回调对象。
 * @param parts 发送流程所需的上下文依赖
 */
function sinkOf(parts: KnowledgeSenderParts): KnowledgeRunnerSink {
  return {
    onDelta: (channel, text) =>
      parts.edit((log) => withDelta(log, channel, text)),
    onStep: (step) => parts.edit((log) => withStep(log, step)),
    onToolsRun: (steps) => parts.edit((log) => steps.reduce(withStep, log)),
    onDone: (reply) => {
      parts.edit((log) => {
        parts.failedQuestion.value = null
        return withReply(log, reply)
      })
      parts.onCompleted?.()
    },
    onError: (message) => parts.edit((log) => withSaid(log, 'error', message)),
    onNote: (text) => parts.edit((log) => withSaid(log, 'note', text)),
  }
}

/**
 * 将异常对象转换为用户可读的错误说明。
 * @param error 捕获的异常值
 */
function reason(error: unknown): string {
  if (error instanceof Error) return error.message
  return '知识库未能生成回答'
}

/**
 * 包装上下文回调，忽略已过期或已取消回合产生的事件。
 * @param parts 原始发送上下文依赖
 * @param controller 当前回合对应的中止控制器
 */
function guardedParts(
  parts: KnowledgeSenderParts,
  controller: AbortController,
): KnowledgeSenderParts {
  /** 判断当前回合是否仍处于活动且未取消状态。 */
  const isCurrent = () =>
    parts.state.running === controller && !controller.signal.aborted
  return {
    ...parts,
    edit: (next) => {
      if (isCurrent()) parts.edit(next)
    },
    onTitled: (title, version) => {
      if (isCurrent()) parts.onTitled?.(title, version)
    },
    onCompleted: () => {
      if (isCurrent()) parts.onCompleted?.()
    },
  }
}
