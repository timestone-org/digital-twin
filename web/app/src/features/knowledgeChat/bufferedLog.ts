/** @fileoverview 对话时间线的缓冲快照与流式合并发布。 */
import { shallowRef } from 'vue'
import { emptyLog, type ConversationLog } from '@/features/ai/conversationLog'

const PUBLISH_INTERVAL_MS = 50 // 流式增量发布节流间隔毫秒数

/** 创建带流式节流发布能力的对话时间线缓冲区。 */
export function createBufferedLog() {
  let disposed = false
  let current = emptyLog()
  const log = shallowRef(current)
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 取消尚未触发的延迟发布。 */
  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  /** 立即将当前日志快照发布给订阅者。 */
  const flush = (): void => {
    cancel()
    if (!disposed) log.value = current
  }
  /**
   * 应用日志变更并按需立即或节流发布快照。
   * @param next 基于当前日志生成新日志的函数
   */
  const edit = (next: (given: ConversationLog) => ConversationLog): void => {
    if (disposed) return
    const previous = current
    current = next(current)
    const continues =
      current.entries.length === previous.entries.length &&
      (current.openText !== null || current.openReasoning !== null)
    if (!continues) flush()
    else if (timer === undefined) timer = setTimeout(flush, PUBLISH_INTERVAL_MS)
  }
  /** 清理挂起任务并停止后续快照发布。 */
  const dispose = (): void => {
    cancel()
    disposed = true
  }
  return { log, edit, flush, dispose }
}
