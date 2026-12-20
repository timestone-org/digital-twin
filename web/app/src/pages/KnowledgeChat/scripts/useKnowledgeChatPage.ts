/** @fileoverview 知识库对话页的组合式交互编排入口。 */
import type { KnowledgeChatReasoningEffort } from '@dt/contracts'
import * as actions from './knowledgeChatActions'
import { createState } from './knowledgeChatState'
import type { KnowledgeConversation } from '@/composables/useKnowledgeConversation'

/**
 * 组合对话页状态与操作方法供页面组件使用。
 * @param chat 可选的外部对话控制器实例
 */
export function useKnowledgeChatPage(chat?: KnowledgeConversation) {
  const state = createState(chat)
  return {
    ...state,
    reload: () => actions.reload(state),
    setShowArchived: (archived: boolean) =>
      actions.setShowArchived(state, archived),
    select: (sessionId: string | null) => actions.select(state, sessionId),
    create: () => actions.create(state),
    rename: (sessionId: string, title: string) =>
      actions.rename(state, sessionId, title),
    archive: (sessionId: string) => actions.archive(state, sessionId),
    remove: (sessionId: string) => actions.remove(state, sessionId),
    send: (text: string, effort?: KnowledgeChatReasoningEffort) =>
      actions.send(state, text, effort),
    setScope: (baseScopeIds: string[] | null) =>
      actions.setScope(state, baseScopeIds),
  }
}
