/** @fileoverview 知识库对话页的响应式状态容器与历史回放控制。 */
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'
import type { KnowledgeChatScopeBase } from '@dt/contracts'

import type { KnowledgeBase } from '@/api/knowledge'
import { readSession } from '@/api/knowledgeChat'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  useKnowledgeConversation,
  type KnowledgeConversation,
} from '@/composables/useKnowledgeConversation'
import { scopeOfIds } from './chatScope'
import { createChatSessionState } from './chatSessionState'

/**
 * 创建知识库对话页所需的完整状态与对话控制器。
 * @param chat 可选的外部对话控制器实例
 */
export function createState(chat?: KnowledgeConversation) {
  const sessionState = createChatSessionState()
  const { selectedId, current } = sessionState
  const error = ref('')
  const hasReplayFailed = ref(false)
  const isLoading = ref(false)
  const showArchived = ref(false)
  const isAsrEnabled = ref(false)
  const liveCardLimit = ref<number>()
  const bases = shallowRef<KnowledgeBase[]>([])
  const pendingScope = ref<string[] | null>(null)
  const replayRace = useRacedFetch()
  const sessionsRace = useRacedFetch()
  const conversation =
    chat ??
    useKnowledgeConversation(
      () => selectedId.value,
      undefined,
      sessionState.renameInPlace,
      sessionState.publishPending,
    )

  if (getCurrentScope() !== undefined) {
    onScopeDispose(() => {
      replayRace.cancel()
      sessionsRace.cancel()
      sessionState.cancelCreation()
    })
  }

  const scope = computed<KnowledgeChatScopeBase[] | null>(() =>
    current.value === null
      ? scopeOfIds(pendingScope.value, bases.value)
      : current.value.base_scope,
  )

  return {
    ...sessionState,
    error,
    hasReplayFailed,
    isLoading,
    showArchived,
    isAsrEnabled,
    liveCardLimit,
    bases,
    pendingScope,
    current,
    scope,
    replayRace,
    sessionsRace,
    chat: withCreationControls(conversation, sessionState),
  }
}

/**
 * 为对话控制器叠加会话创建期间的运行态与取消控制。
 * @param conversation 基础对话控制器
 * @param state 会话状态容器
 */
function withCreationControls(
  conversation: KnowledgeConversation,
  state: ReturnType<typeof createChatSessionState>,
): KnowledgeConversation {
  return {
    ...conversation,
    isRunning: computed(
      () => state.isCreating.value || conversation.isRunning.value,
    ),
    stop: () => {
      state.cancelCreation()
      conversation.stop()
    },
    clear: () => {
      state.cancelCreation()
      conversation.clear()
    },
  }
}

/** 知识库对话页完整状态类型。 */
export type KnowledgeChatState = ReturnType<typeof createState>

/**
 * 执行异步操作并将异常信息写入页面错误状态。
 * @param state 对话页状态
 * @param run 待执行的异步操作
 */
export async function guarded(
  state: KnowledgeChatState,
  run: () => Promise<void>,
): Promise<void> {
  state.error.value = ''
  try {
    await run()
  } catch (cause) {
    state.error.value = messageOf(cause)
  }
}

/**
 * 提取面向用户展示的错误提示文本。
 * @param cause 捕获的异常对象
 */
export function messageOf(cause: unknown): string {
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : '操作失败，请重试'
}

/**
 * 加载并恢复当前选中会话的历史对话记录。
 * @param state 对话页状态
 */
export async function replaySelected(state: KnowledgeChatState): Promise<void> {
  const id = state.selectedId.value
  state.hasReplayFailed.value = false
  if (id === null) {
    state.replayRace.cancel()
    state.chat.clear()
    return
  }
  await state.replayRace.run((signal) => readSession(id, signal), {
    ok: (detail) => {
      state.hasReplayFailed.value = false
      state.chat.restore(detail)
    },
    fail: () => {
      state.hasReplayFailed.value = true
      state.chat.note('对话历史加载失败，当前将从空白会话继续。')
    },
    settled: () => undefined,
  })
}
