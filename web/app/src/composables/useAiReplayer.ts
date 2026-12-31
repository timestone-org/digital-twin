/**
 * @fileoverview 读取已保存的会话历史并恢复时间线。
 */
import { readSession } from '@/api/assistant'
import type { AiConversation } from '@/composables/useAiConversation'
import { useRacedFetch } from '@/composables/useRacedFetch'

/**
 * 装配会话回放与取消。
 * @param chat 当前工作面对话
 */
export function createReplayer(chat: AiConversation): {
  replay: (sessionId: string) => Promise<void>
  abort: () => void
} {
  const raced = useRacedFetch()

  /**
   * 读取并恢复指定会话的历史记录。
   * @param sessionId 会话标识
   */
  async function replay(sessionId: string): Promise<void> {
    if (chat.entries.value.length > 0 || chat.isRunning.value) return
    await raced.run((signal) => readSession(sessionId, signal), {
      ok: (detail) => {
        if (detail !== null) chat.restore(detail)
      },
      fail: () => chat.note('对话历史加载失败，当前将从空白会话继续。'),
      settled: () => {},
    })
  }

  return {
    replay,
    abort: raced.cancel,
  }
}
