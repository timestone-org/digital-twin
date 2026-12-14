/**
 * @fileoverview 「发一句话」这个动作：掐上一个回合、开新的、跑循环、收摊。
 *
 * 与助手那份（`features/ai/conversationSender.ts`）同构，少了工作面与计划。
 * ⚠ 这几步的顺序错一步，就是「两个回合的步骤交替写进同一个列表」。
 */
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
import type { KnowledgeReasoningEffort } from '@dt/contracts'
import type { RunState } from '@/features/ai/conversationSender'
import {
  runKnowledgeTurn,
  type KnowledgeAdvanceStream,
  type KnowledgeRunnerSink,
} from './turnRunner'

export interface KnowledgeSenderParts {
  sessionId: () => string | null
  advance: KnowledgeAdvanceStream
  state: RunState
  isRunning: Ref<boolean>
  failedQuestion: Ref<ChatEntry | null>
  edit: (next: (given: ConversationLog) => ConversationLog) => void
  /** 掐掉上一个回合，但**不往时间线上写字**。 */
  abort: () => void
  /** 服务端给这个会话自动起了标题。 */
  onTitled?: ((title: string, rowVersion: number) => void) | undefined
  onCompleted?: (() => void) | undefined
}

/** 造出「发一句话」这个动作。 */
export function createKnowledgeSender(
  parts: KnowledgeSenderParts,
): (text: string, effort?: KnowledgeReasoningEffort) => Promise<void> {
  return async function send(
    text: string,
    effort?: KnowledgeReasoningEffort,
  ): Promise<void> {
    const id = parts.sessionId()
    if (id === null) {
      parts.edit((log) => withSaid(log, 'error', '请选择现有对话或新建对话。'))
      return
    }
    // 连着发两句时先掐掉上一个，否则两条流的步骤会交替写进同一个列表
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

/** 开始一次提问，精确重试时复用回放的气泡。 */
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

function reason(error: unknown): string {
  if (error instanceof Error) return error.message
  return '知识库未能生成回答'
}

/** 清屏或切会话后，旧回合的迟到事件不能写入新时间线。 */
function guardedParts(
  parts: KnowledgeSenderParts,
  controller: AbortController,
): KnowledgeSenderParts {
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
