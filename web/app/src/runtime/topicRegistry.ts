/** @fileoverview 实时主题与订阅者的本地登记表，用于维护主题订阅关系与事件分发。 */

import type { ServerErrorFrame } from '@dt/contracts'

/** 主题消息处理回调，可附带不可用与错误通知钩子。 */
export type TopicHandler = ((payload: Record<string, unknown>) => void) & {
  onUnavailable?: (message: string) => void
  onError?: (error: ServerErrorFrame) => void
}

/** 主题订阅登记表接口。 */
export interface TopicRegistry {
  /**
   * 登记订阅者并标识是否为该主题的首个订阅者。
   * @param topic 主题名称
   * @param handler 订阅回调
   */
  add: (topic: string, handler: TopicHandler) => boolean
  /**
   * 移除订阅者并标识该主题是否已无剩余订阅者。
   * @param topic 主题名称
   * @param handler 订阅回调
   */
  remove: (topic: string, handler: TopicHandler) => boolean
  /**
   * 清除指定主题的全部订阅并通知订阅者订阅已不可用。
   * @param topic 主题名称
   */
  forget: (topic: string) => void
  /**
   * 向指定主题的当前订阅者分发错误帧。
   * @param topic 主题名称
   * @param error 服务端错误帧
   */
  notifyError: (topic: string, error: ServerErrorFrame) => void
  /** 获取当前已登记的全部主题名称。 */
  topics: () => string[]
  /**
   * 获取指定主题的当前订阅者快照。
   * @param topic 主题名称
   */
  listeners: (topic: string) => TopicHandler[]
  /** 清空全部主题与订阅记录。 */
  clear: () => void
}

/** 创建空的主题订阅登记表。 */
export function createTopicRegistry(): TopicRegistry {
  const handlers = new Map<string, Set<TopicHandler>>()
  return {
    /**
     * 登记订阅者并标识是否为该主题的首个订阅者。
     * @param topic 主题名称
     * @param handler 订阅回调
     */
    add(topic, handler) {
      const existing = handlers.get(topic)
      if (existing !== undefined) {
        existing.add(handler)
        return false
      }
      handlers.set(topic, new Set([handler]))
      return true
    },
    /**
     * 移除订阅者并标识该主题是否已无剩余订阅者。
     * @param topic 主题名称
     * @param handler 订阅回调
     */
    remove(topic, handler) {
      const bucket = handlers.get(topic)
      if (bucket === undefined) return false
      bucket.delete(handler)
      if (bucket.size > 0) return false
      handlers.delete(topic)
      return true
    },
    /**
     * 清除指定主题的全部订阅并通知订阅者订阅已不可用。
     * @param topic 主题名称
     */
    forget(topic) {
      const revoked = [...(handlers.get(topic) ?? [])]
      handlers.delete(topic)
      for (const handler of revoked)
        handler.onUnavailable?.('实时订阅已被撤回，请检查查看权限')
    },
    /**
     * 向指定主题的当前订阅者分发错误帧。
     * @param topic 主题名称
     * @param error 服务端错误帧
     */
    notifyError(topic, error) {
      for (const handler of [...(handlers.get(topic) ?? [])]) {
        handler.onError?.(error)
      }
    },
    /** 获取当前已登记的全部主题名称。 */
    topics() {
      return [...handlers.keys()]
    },
    /**
     * 获取指定主题的当前订阅者快照。
     * @param topic 主题名称
     */
    listeners(topic) {
      return [...(handlers.get(topic) ?? [])]
    },
    /** 清空全部主题与订阅记录。 */
    clear() {
      handlers.clear()
    },
  }
}
