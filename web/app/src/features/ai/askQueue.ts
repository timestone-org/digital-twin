/** @fileoverview 对话侧提问队列，管理挂起提问的展示、回答结单与批量取消。 */
import type { Ref } from 'vue'
import type { AssistantAskAnswer, AssistantAskRequest } from '@dt/contracts'

import {
  ASK_CANCELLED,
  clearAskHandler,
  setAskHandler,
  type AskHandler,
} from './askBridge'
import { withAnswered, withAsk, type ConversationLog } from './conversationLog'

/** 对话级提问队列控制器。 */
export interface AskQueue {
  /** 本条对话自有的提问入口。 */
  ask: AskHandler
  /** 提交指定提问的回答；忽略未知标识。 */
  answer: (id: string, answer: AssistantAskAnswer) => void
  /** 将所有挂起的提问统一结为取消。 */
  cancelAll: () => void
  /** 将当前队列重新挂回全局提问桥。 */
  attach: () => void
  /** 从全局提问桥注销当前队列。 */
  detach: () => void
}

/** 创建提问队列所需的外部状态依赖。 */
export interface AskQueueParts {
  edit: (next: (log: ConversationLog) => ConversationLog) => void
  /** 是否存在等待回答的提问。 */
  isAsking: Ref<boolean>
}

/** 等待回答的挂起提问结算句柄。 */
interface Waiting {
  settle: (answer: AssistantAskAnswer) => void
}

let seed = 0

/** 生成唯一的提问条目标识。 */
function nextAskId(): string {
  seed += 1
  return `a${seed}`
}

/**
 * 创建提问队列并注册为当前提问处理器。
 * @param parts 对话记录更新器与提问状态引用
 */
export function createAskQueue(parts: AskQueueParts): AskQueue {
  const waiting = new Map<string, Waiting>()

  /**
   * 结算指定提问并同步更新状态与记录。
   * @param id 提问标识
   * @param answer 用户回答或取消回执
   */
  function settle(id: string, answer: AssistantAskAnswer): void {
    const one = waiting.get(id)
    if (one === undefined) return
    waiting.delete(id)
    parts.isAsking.value = waiting.size > 0
    parts.edit((log) => withAnswered(log, id, answer))
    one.settle(answer)
  }

  /**
   * 登记新提问并等待用户提交回答。
   * @param request 提问内容与选项
   */
  async function handler(
    request: AssistantAskRequest,
  ): Promise<AssistantAskAnswer> {
    const id = nextAskId()
    parts.edit((log) => withAsk(log, id, request))
    parts.isAsking.value = true
    return new Promise<AssistantAskAnswer>((resolve) => {
      waiting.set(id, { settle: resolve })
    })
  }

  setAskHandler(handler)

  return {
    ask: handler,
    answer: settle,
    cancelAll: () => {
      for (const id of [...waiting.keys()]) settle(id, ASK_CANCELLED)
    },
    attach: () => setAskHandler(handler),
    detach: () => clearAskHandler(handler),
  }
}

/** 仅供测试使用：重置提问标识计数器。 */
export function __resetAskIds(): void {
  seed = 0
}
