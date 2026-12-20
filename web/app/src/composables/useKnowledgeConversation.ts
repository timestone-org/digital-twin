/** @fileoverview 知识库对话运行态，维护消息时间线与当前回合控制。 */
import { computed, onScopeDispose, ref, shallowRef, type Ref } from 'vue'
import type {
  AssistantAskAnswer,
  KnowledgeChatReasoningEffort,
  KnowledgeChatSessionDetail,
} from '@dt/contracts'

import { createBufferedLog } from '@/features/knowledgeChat/bufferedLog'

import { advanceTurn } from '@/api/knowledgeChat'
import { createAskQueue, type AskQueue } from '@/features/ai/askQueue'
import {
  emptyLog,
  withSaid,
  type ChatEntry,
} from '@/features/ai/conversationLog'
import type { RunState } from '@/features/ai/conversationSender'
import { replayKnowledgeLog } from '@/features/knowledgeChat/liveReplay'
import {
  createKnowledgeSender,
  type KnowledgeSenderParts,
} from '@/features/knowledgeChat/sender'
import type { KnowledgeAdvanceStream } from '@/features/knowledgeChat/turnRunner'

/** 知识库对话状态与交互操作契约。 */
export interface KnowledgeConversation {
  entries: Ref<readonly ChatEntry[]>
  isRunning: Ref<boolean>
  /** 是否正在等待用户回答提问。 */
  isAsking: Ref<boolean>
  /** 发送消息并执行一个对话回合。 */
  send: (text: string, effort?: KnowledgeChatReasoningEffort) => Promise<void>
  /** 终止当前进行中的回合。 */
  stop: () => void
  /** 清空当前展示的消息时间线。 */
  clear: () => void
  /** 使用会话历史详情替换当前时间线；回合运行中时忽略。 */
  restore: (detail: KnowledgeChatSessionDetail) => void
  /** 提交用户对提问卡片的回答。 */
  answerAsk: (id: string, answer: AssistantAskAnswer) => void
  /** 向时间线追加一条界面提示消息。 */
  note: (text: string) => void
}

/**
 * 创建知识库对话状态与控制方法。
 * @param sessionId 当前会话标识读取函数
 * @param advance 回合推进流函数
 * @param onTitled 会话自动命名后的回调
 * @param onCompleted 回合完成事件回调
 */
export function useKnowledgeConversation(
  sessionId: () => string | null,
  advance: KnowledgeAdvanceStream = advanceTurn,
  onTitled?: (title: string, rowVersion: number) => void,
  onCompleted?: () => void,
): KnowledgeConversation {
  const { log, edit, flush, dispose } = createBufferedLog()
  const isRunning = ref(false)
  const isAsking = ref(false)
  const state: RunState = { running: null }
  const asks = createAskQueue({ edit, isAsking })

  const parts: KnowledgeSenderParts = {
    sessionId,
    advance,
    onTitled,
    onCompleted,
    state,
    isRunning,
    failedQuestion: shallowRef<ChatEntry | null>(null),
    edit,
    abort: () => {
      state.running?.abort()
      state.running = null
      asks.cancelAll()
    },
  }

  onScopeDispose(() => {
    dispose()
    parts.abort()
    asks.detach()
  })

  return {
    entries: computed(() => log.value.entries),
    isRunning,
    isAsking,
    send: async (text, effort) => {
      try {
        await createKnowledgeSender(parts)(text, effort)
      } finally {
        flush()
      }
    },
    ...controlsOf(parts, asks),
  }
}

/**
 * 构建回合停止、清空、历史回放、提问答复与提示追加动作。
 * @param parts 对话发送器依赖集合
 * @param asks 提问队列控制器
 */
function controlsOf(
  parts: KnowledgeSenderParts,
  asks: AskQueue,
): Pick<
  KnowledgeConversation,
  'stop' | 'clear' | 'restore' | 'answerAsk' | 'note'
> {
  return {
    stop: () => {
      const wasRunning = parts.state.running !== null
      parts.abort()
      parts.isRunning.value = false
      if (wasRunning) parts.edit((given) => withSaid(given, 'note', '已停下'))
    },
    clear: () => {
      parts.abort()
      parts.isRunning.value = false
      parts.failedQuestion.value = null
      parts.edit(() => emptyLog())
    },
    restore: (detail) => {
      if (parts.state.running !== null) return
      parts.edit(() => restoreLog(parts, detail))
    },
    answerAsk: asks.answer,
    note: (text) => parts.edit((given) => withSaid(given, 'note', text)),
  }
}

/**
 * 从会话详情重建消息时间线并记录末尾可复用的失败提问。
 * @param parts 对话发送器依赖集合
 * @param detail 会话详情数据
 */
function restoreLog(
  parts: KnowledgeSenderParts,
  detail: KnowledgeChatSessionDetail,
) {
  const log = replayKnowledgeLog(detail)
  const stored = detail.messages.at(-1)
  const entry = log.entries.at(-1)
  const failed =
    stored?.role === 'user' &&
    stored.content_json.turn_failed === true &&
    entry?.role === 'user' &&
    entry.text === stored.content_json.text
  parts.failedQuestion.value = failed ? entry : null
  return failed && detail.last_error !== null
    ? withSaid(log, 'error', detail.last_error)
    : log
}
