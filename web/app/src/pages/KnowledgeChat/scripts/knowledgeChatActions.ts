/** @fileoverview 知识库对话页的会话管理、检索范围与消息发送操作。 */
import {
  KNOWLEDGE_CHAT_CONFLICT_CODE,
  type KnowledgeChatReasoningEffort,
} from '@dt/contracts'
import { useToast } from '@dt/ui'

import { BizError } from '@/api/client'
import { listBases, readCapability } from '@/api/knowledge'
import {
  archiveSession,
  createSession,
  deleteSession,
  listSessions,
  renameSession,
  setSessionScope,
} from '@/api/knowledgeChat'
import { guarded, messageOf, replaySelected } from './knowledgeChatState'
import type { KnowledgeChatState } from './knowledgeChatState'

/**
 * 并行加载会话列表、知识库列表与语音能力配置。
 * @param state 对话页状态
 */
export async function reload(state: KnowledgeChatState): Promise<void> {
  await Promise.all([
    loadSessions(state),
    loadBases(state),
    loadSpeechCapability(state),
  ])
}

/**
 * 加载可供范围选择器使用的知识库列表。
 * @param state 对话页状态
 */
async function loadBases(state: KnowledgeChatState): Promise<void> {
  try {
    state.bases.value = await listBases()
  } catch {
    state.bases.value = []
  }
}

/**
 * 加载当前筛选条件下的会话列表。
 * @param state 对话页状态
 */
async function loadSessions(state: KnowledgeChatState): Promise<void> {
  const archived = state.showArchived.value
  state.error.value = ''
  state.isLoading.value = true
  await state.sessionsRace.run(() => listSessions(archived), {
    ok: (rows) => {
      state.sessions.value = rows
    },
    fail: (cause) => {
      state.error.value = messageOf(cause)
    },
    settled: () => {
      state.isLoading.value = false
    },
  })
}

/**
 * 切换会话列表的归档筛选视图并清空当前选中会话。
 * @param state 对话页状态
 * @param archived 是否查看已归档会话
 */
export async function setShowArchived(
  state: KnowledgeChatState,
  archived: boolean,
): Promise<void> {
  if (state.showArchived.value === archived) return
  state.showArchived.value = archived
  state.sessionsRace.cancel()
  await select(state, null)
  await loadSessions(state)
}

/**
 * 加载语音识别与实时卡片上限能力配置。
 * @param state 对话页状态
 */
async function loadSpeechCapability(state: KnowledgeChatState): Promise<void> {
  try {
    const capability = await readCapability()
    state.isAsrEnabled.value = capability.isAsrEnabled
    state.liveCardLimit.value = capability.chatMaxActiveLiveCards
  } catch {
    state.isAsrEnabled.value = false
    state.liveCardLimit.value = undefined
  }
}

/**
 * 切换当前会话并回放其历史记录；取消正在进行的回合。
 * @param state 对话页状态
 * @param sessionId 目标会话标识，为 null 时回到空白草稿
 */
export async function select(
  state: KnowledgeChatState,
  sessionId: string | null,
): Promise<void> {
  if (
    sessionId !== null &&
    sessionId === state.selectedId.value &&
    state.error.value === '' &&
    !state.hasReplayFailed.value
  ) {
    return
  }
  state.chat.clear()
  state.pendingSession.value = null
  state.selectedId.value = sessionId
  state.pendingScope.value = null
  await guarded(state, () => replaySelected(state))
}

/**
 * 回到空白草稿以准备发起新会话。
 * @param state 对话页状态
 */
export async function create(state: KnowledgeChatState): Promise<void> {
  if (state.selectedId.value === null && !state.isCreating.value) return
  await select(state, null)
}

/**
 * 更新当前会话或待创建会话的知识库检索范围。
 * @param state 对话页状态
 * @param baseScopeIds 选中的知识库标识列表，为 null 时表示全部知识库
 */
export async function setScope(
  state: KnowledgeChatState,
  baseScopeIds: string[] | null,
): Promise<void> {
  const one = state.current.value
  if (one === null) {
    state.pendingScope.value = baseScopeIds
    return
  }
  await guarded(state, async () => {
    try {
      const updated = await setSessionScope(
        one.id,
        baseScopeIds,
        one.row_version,
      )
      if (state.pendingSession.value?.id === updated.id) {
        state.pendingSession.value = updated
      }
      state.sessions.value = state.sessions.value.map((each) =>
        each.id === updated.id ? updated : each,
      )
    } catch (cause) {
      if (
        cause instanceof BizError &&
        cause.code === KNOWLEDGE_CHAT_CONFLICT_CODE
      ) {
        await loadSessions(state)
        throw new Error(
          '其他会话已更新检索范围。系统已加载最新配置，请重新修改。',
        )
      }
      throw cause
    }
  })
}

/**
 * 重命名指定会话并同步列表中的标题。
 * @param state 对话页状态
 * @param sessionId 目标会话标识
 * @param title 新标题
 */
export async function rename(
  state: KnowledgeChatState,
  sessionId: string,
  title: string,
): Promise<void> {
  await guarded(state, async () => {
    const updated = await renameSession(sessionId, title.trim())
    state.sessions.value = state.sessions.value.map((one) =>
      one.id === sessionId ? updated : one,
    )
    useToast().success('已重命名对话')
  })
}

/**
 * 归档指定会话并将其从当前列表移除。
 * @param state 对话页状态
 * @param sessionId 目标会话标识
 */
export async function archive(
  state: KnowledgeChatState,
  sessionId: string,
): Promise<void> {
  await guarded(state, async () => {
    await archiveSession(sessionId)
    await dropFromList(state, sessionId)
    useToast().success('已归档对话')
  })
}

/**
 * 删除指定会话并将其从当前列表移除。
 * @param state 对话页状态
 * @param sessionId 目标会话标识
 */
export async function remove(
  state: KnowledgeChatState,
  sessionId: string,
): Promise<void> {
  await guarded(state, async () => {
    await deleteSession(sessionId)
    await dropFromList(state, sessionId)
    useToast().success('已删除对话')
  })
}

/**
 * 发送用户提问；尚无当前会话时先创建会话再发送。
 * @param state 对话页状态
 * @param text 提问内容
 * @param effort 可选的推理强度
 */
export async function send(
  state: KnowledgeChatState,
  text: string,
  effort?: KnowledgeChatReasoningEffort,
): Promise<void> {
  const wanted = text.trim()
  if (wanted === '' || state.chat.isRunning.value) return
  if (state.selectedId.value === null) {
    await startFirstTurn(state, wanted, effort)
    return
  }
  await state.chat.send(wanted, effort)
}

/**
 * 创建新会话并发送首轮提问。
 * @param state 对话页状态
 * @param text 提问内容
 * @param effort 可选的推理强度
 */
async function startFirstTurn(
  state: KnowledgeChatState,
  text: string,
  effort?: KnowledgeChatReasoningEffort,
): Promise<void> {
  state.error.value = ''
  state.isCreating.value = true
  let createdId: string | null = null
  await state.creationRace.run(
    () => createSession('', state.pendingScope.value),
    {
      ok: (made) => {
        createdId = made.id
        state.pendingSession.value = made
        state.selectedId.value = made.id
      },
      fail: (cause) => {
        state.error.value = messageOf(cause)
      },
      settled: () => {
        state.isCreating.value = false
      },
    },
  )
  if (createdId !== null && state.selectedId.value === createdId) {
    await state.chat.send(text, effort)
  }
}

/**
 * 从会话列表中移除指定项，并在其处于选中态时清空选择。
 * @param state 对话页状态
 * @param sessionId 目标会话标识
 */
async function dropFromList(
  state: KnowledgeChatState,
  sessionId: string,
): Promise<void> {
  state.sessions.value = state.sessions.value.filter(
    (one) => one.id !== sessionId,
  )
  if (state.selectedId.value === sessionId) await select(state, null)
}
