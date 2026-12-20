/** @fileoverview 助手对话运行态，维护会话时间线、执行计划、上下文用量、回合启停与提问交互。 */
import {
  computed,
  getCurrentInstance,
  onActivated,
  onDeactivated,
  onScopeDispose,
  ref,
  type Ref,
} from 'vue'
import type {
  AssistantAskAnswer,
  AssistantContextUsage,
  AssistantPlan,
  AssistantSessionDetail,
  AssistantSurfaceKind,
} from '@dt/contracts'

import { createAskQueue, type AskQueue } from '@/features/ai/askQueue'
import {
  emptyLog,
  withSaid,
  type ChatEntry,
  type ConversationLog,
} from '@/features/ai/conversationLog'
import {
  createSender,
  type RunState,
  type SenderParts,
} from '@/features/ai/conversationSender'
import { replayedLog } from '@/features/ai/replayLog'
import type { AiSurface } from '@/features/ai/surfaces'

export type { ChatEntry }

/** 助手对话运行态与操作契约。 */
export interface AiConversation {
  entries: Ref<readonly ChatEntry[]>
  isRunning: Ref<boolean>
  /** 助手当前是否正在等待用户回答。 */
  isAsking: Ref<boolean>
  /** 当前执行计划快照，无计划时为 null。 */
  plan: Ref<AssistantPlan | null>
  contextUsage: Ref<AssistantContextUsage | null>
  /** 发送消息并执行一个对话回合。 */
  send: (text: string, images?: string[]) => Promise<void>
  /** 停止当前正在执行的回合。 */
  stop: () => void
  /** 清空当前视图中的对话内容。 */
  clear: () => void
  /** 从已保存会话详情恢复时间线与计划；回合运行中忽略。 */
  restore: (detail: AssistantSessionDetail) => void
  /** 提交用户对提问卡片的答复。 */
  answerAsk: (id: string, answer: AssistantAskAnswer) => void
  /** 向时间线追加一条界面提示消息。 */
  note: (text: string) => void
}

/**
 * 创建并管理一段助手对话运行态。
 * @param sessionId 会话标识读取函数，未创建时返回 null
 * @param surface 当前工作面信息读取函数
 */
export function useAiConversation(
  sessionId: () => string | null,
  surface: () => {
    kind: AssistantSurfaceKind
    label: string
    instance?: AiSurface
  },
): AiConversation {
  const log = ref<ConversationLog>(emptyLog())
  const isRunning = ref(false)
  const isAsking = ref(false)
  const plan = ref<AssistantPlan | null>(null)
  const contextUsage = ref<AssistantContextUsage | null>(null)
  const state: RunState = { running: null }
  /**
   * 更新对话时间线状态。
   * @param next 时间线转换函数
   */
  const edit = (next: (given: ConversationLog) => ConversationLog): void => {
    log.value = next(log.value)
  }
  const asks = createAskQueue({ edit, isAsking })

  const parts: SenderParts = {
    sessionId,
    surface,
    state,
    isRunning,
    edit,
    plan,
    contextUsage,
    abort: () => {
      state.running?.abort()
      state.running = null
      asks.cancelAll()
    },
    ask: asks.ask,
  }

  if (getCurrentInstance() !== null) {
    onActivated(() => asks.attach())
    onDeactivated(() => {
      parts.abort()
      asks.detach()
    })
  }

  onScopeDispose(() => {
    parts.abort()
    asks.detach()
  })

  return {
    entries: computed(() => log.value.entries),
    isRunning,
    isAsking,
    plan,
    contextUsage,
    send: createSender(parts),
    ...controlsOf(parts, asks),
  }
}

/**
 * 创建对话控制操作集合（停止、清空、恢复、答复与提示）。
 * @param parts 对话运行态依赖
 * @param asks 提问队列控制器
 */
function controlsOf(
  parts: SenderParts,
  asks: AskQueue,
): Pick<AiConversation, 'stop' | 'clear' | 'restore' | 'answerAsk' | 'note'> {
  return {
    stop: () => {
      const wasRunning = parts.state.running !== null
      parts.abort()
      parts.isRunning.value = false
      if (parts.contextUsage.value?.state === 'compressing') {
        parts.contextUsage.value = null
      }
      if (wasRunning) parts.edit((given) => withSaid(given, 'note', '已停下'))
    },
    clear: () => {
      parts.abort()
      parts.isRunning.value = false
      parts.edit(() => emptyLog())
      parts.plan.value = null
      parts.contextUsage.value = null
    },
    restore: (detail) => {
      if (parts.state.running !== null) return
      parts.edit(() => replayedLog(detail))
      parts.plan.value = detail.plan_json
      parts.contextUsage.value = null
    },
    answerAsk: asks.answer,
    note: (text) => parts.edit((given) => withSaid(given, 'note', text)),
  }
}
