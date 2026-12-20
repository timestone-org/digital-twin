/**
 * @fileoverview 跨工作面通用的内建客户端工具定义与分发入口。
 */
import {
  ASSISTANT_ASK_TOOL,
  type AssistantAskOption,
  type AssistantAskRequest,
  type AssistantToolCall,
} from '@dt/contracts'

import { askUser, type AskHandler } from './askBridge'
import { UnsupportedTool } from './surfaces'

export const BUILTIN_CLIENT_TOOLS: readonly string[] = [ASSISTANT_ASK_TOOL] // 通用内建客户端工具名称列表

/**
 * 判断工具名称是否属于内建客户端工具。
 * @param name 工具名称
 */
export function isBuiltinTool(name: string): boolean {
  return BUILTIN_CLIENT_TOOLS.includes(name)
}

/**
 * 执行指定内建客户端工具。
 * @param call 助手工具调用信息
 * @param ask 用户提问处理器
 */
export async function runBuiltinTool(
  call: AssistantToolCall,
  ask: AskHandler = askUser,
): Promise<unknown> {
  if (call.name !== ASSISTANT_ASK_TOOL) throw new UnsupportedTool(call.name)
  return ask(askRequestOf(call.arguments))
}

/**
 * 解析并校验用户提问工具的参数。
 * @param given 原始工具调用参数
 */
export function askRequestOf(
  given: Record<string, unknown>,
): AssistantAskRequest {
  const question = readText(given.question)
  const options = readOptions(given.options)
  if (question === '') throw new Error('user.ask 要给一句问题')
  if (options.length === 0) {
    throw new Error('user.ask 需要提供 2 至 6 个选项')
  }
  const label = readText(given.free_text_label)
  return {
    question,
    options,
    allow_multiple: given.allow_multiple === true,
    allow_free_text: given.allow_free_text === true,
    free_text_label: label === '' ? null : label,
  }
}

/**
 * 从未知值中筛选有效的提问选项。
 * @param given 原始选项输入
 */
function readOptions(given: unknown): AssistantAskOption[] {
  if (!Array.isArray(given)) return []
  const items: unknown[] = given
  return items.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return []
    const shape: Record<string, unknown> = { ...item }
    const value = readText(shape.value)
    const label = readText(shape.label)
    const hint = readText(shape.hint)
    if (value === '' || label === '') return []
    return [{ value, label, ...(hint === '' ? {} : { hint }) }]
  })
}

/**
 * 将未知值安全读取为字符串，非字符串返回空串。
 * @param given 原始输入值
 */
function readText(given: unknown): string {
  return typeof given === 'string' ? given : ''
}
