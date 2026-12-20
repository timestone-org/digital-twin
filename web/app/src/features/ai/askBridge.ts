/** @fileoverview 提问桥接接口，将提问请求转发给已注册的界面处理器；未注册时返回取消结果。 */
import type { AssistantAskAnswer, AssistantAskRequest } from '@dt/contracts'

/** 接收提问请求并返回用户回答的处理器函数。 */
export type AskHandler = (
  request: AssistantAskRequest,
) => Promise<AssistantAskAnswer>

// 提问未接管或已中止时的默认取消回执
export const ASK_CANCELLED: AssistantAskAnswer = {
  picked: [],
  free_text: null,
  is_cancelled: true,
}

let handler: AskHandler | null = null

/**
 * 注册当前提问处理器，重复调用时以最后一次为准。
 * @param next 新的提问处理器
 */
export function setAskHandler(next: AskHandler): void {
  handler = next
}

/**
 * 仅当当前处理器与指定实例一致时注销该处理器。
 * @param given 注册时传入的处理器引用
 */
export function clearAskHandler(given: AskHandler): void {
  if (handler === given) handler = null
}

/**
 * 向用户发起提问并等待回答；未注册处理器时返回取消回执。
 * @param request 提问内容与选项
 */
export async function askUser(
  request: AssistantAskRequest,
): Promise<AssistantAskAnswer> {
  const ask = handler
  if (ask === null) return ASK_CANCELLED
  return ask(request)
}

/** 仅供测试使用：清空已注册的提问处理器。 */
export function __resetAskHandler(): void {
  handler = null
}
