/**
 * @fileoverview 知识库对话页的动作：列、建、选、改名、归档、删、发一句。
 */
import {
  KNOWLEDGE_CHAT_CONFLICT_CODE,
  type KnowledgeReasoningEffort,
} from '@dt/contracts'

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
 * 首屏：对话清单、知识库清单与「接没接语音识别」并行取。
 * @param state 页面状态
 */
export async function reload(state: KnowledgeChatState): Promise<void> {
  await Promise.all([
    loadSessions(state),
    loadBases(state),
    loadSpeechCapability(state),
  ])
}

/** 取库清单给范围选择器用。取不到只剩「全部」一项，不为它挡对话、也不报错。 */
async function loadBases(state: KnowledgeChatState): Promise<void> {
  try {
    state.bases.value = await listBases()
  } catch {
    state.bases.value = []
  }
}

/**
 * 取对话清单。⚠ 不自动选中第一个：用户进来多半是要开新的一问，
 * 自动选中上一次的会让他对着一段旧对话发新问题。
 */
async function loadSessions(state: KnowledgeChatState): Promise<void> {
  await guarded(state, async () => {
    state.isLoading.value = true
    try {
      state.sessions.value = await listSessions(state.showArchived.value)
    } finally {
      state.isLoading.value = false
    }
  })
}

/** 切换进行中/已归档会话清单，并清空当前选中态避免视图错位。 */
export async function setShowArchived(
  state: KnowledgeChatState,
  archived: boolean,
): Promise<void> {
  if (state.showArchived.value === archived) return
  state.showArchived.value = archived
  await select(state, null)
  await loadSessions(state)
}

/** 取不到能力就按未接语音和默认实时卡片上限处理，不阻断对话也不报错。 */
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
 * 切到某个对话并回放它的历史。
 * ⚠ 先掐掉正跑着的回合：不掐的话它的步骤会继续写进新对话的时间线。
 * @param state 页面状态
 * @param sessionId 切到哪个；null = 一个都不选
 */
export async function select(
  state: KnowledgeChatState,
  sessionId: string | null,
): Promise<void> {
  // ⚠ 再点已选中的那条什么都不做：clear 会掐掉正在跑的回合，工具调用没回执会锁死会话。
  // 回放失败时仍允许重点一次来重试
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
  // 暂存的范围只服务「下一个新对话」；切过去之后由那条会话自己的范围说了算
  state.pendingScope.value = null
  await guarded(state, () => replaySelected(state))
}

/**
 * 回到空白草稿；已经在空白草稿时保持原样。
 * @param state 页面状态
 */
export async function create(state: KnowledgeChatState): Promise<void> {
  if (state.selectedId.value === null && !state.isCreating.value) return
  await select(state, null)
}

/**
 * 改这次对话的检索范围。还没有会话时先暂存，建会话那一刻带上去。
 * ⚠ 冲突（别处刚改过）时重新载入清单并说清楚：默默覆盖的话，另一个标签页刚
 * 划好的范围会不声不响地没掉。
 * @param state 页面状态
 * @param baseScopeIds 选中的库；null = 全部知识库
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
 * 改标题。
 * @param state 页面状态
 * @param sessionId 哪个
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
  })
}

/**
 * 归档：从清单里拿掉，历史不删。
 * @param state 页面状态
 * @param sessionId 哪个
 */
export async function archive(
  state: KnowledgeChatState,
  sessionId: string,
): Promise<void> {
  await guarded(state, async () => {
    await archiveSession(sessionId)
    await dropFromList(state, sessionId)
  })
}

/**
 * 删对话。
 * @param state 页面状态
 * @param sessionId 哪个
 */
export async function remove(
  state: KnowledgeChatState,
  sessionId: string,
): Promise<void> {
  await guarded(state, async () => {
    await deleteSession(sessionId)
    await dropFromList(state, sessionId)
  })
}

/**
 * 发一句话。⚠ 还没有对话时**先建一个再发**：进来就想问的人不该先找一个
 * 「新建」按钮。
 * @param state 页面状态
 * @param text 说了什么
 */
export async function send(
  state: KnowledgeChatState,
  text: string,
  effort?: KnowledgeReasoningEffort,
): Promise<void> {
  const wanted = text.trim()
  if (wanted === '' || state.chat.isRunning.value) return
  if (state.selectedId.value === null) {
    await startFirstTurn(state, wanted, effort)
    return
  }
  await state.chat.send(wanted, effort)
}

/** 首句发送时创建会话，首轮完成前不放进清单。 */
async function startFirstTurn(
  state: KnowledgeChatState,
  text: string,
  effort?: KnowledgeReasoningEffort,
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

async function dropFromList(
  state: KnowledgeChatState,
  sessionId: string,
): Promise<void> {
  state.sessions.value = state.sessions.value.filter(
    (one) => one.id !== sessionId,
  )
  if (state.selectedId.value === sessionId) await select(state, null)
}
