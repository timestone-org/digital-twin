/** @fileoverview 根据相邻实际工具回执还原历史中的客户端步骤状态。 */
import type { AssistantStep } from '@dt/contracts'

/** 回放步骤恢复所需的历史消息结构。 */
interface HistoryMessage {
  role: string
  content_json: Record<string, unknown>
}

/**
 * 收集指定消息之后相邻工具消息中的实际回执。
 * @param messages 历史消息列表
 * @param index 当前消息下标
 */
export function followingReceipts(
  messages: readonly HistoryMessage[],
  index: number,
): Map<string, string> {
  const receipts = new Map<string, string>()
  for (const message of messages.slice(index + 1)) {
    if (message.role !== 'tool') break
    const id = message.content_json.tool_call_id
    const text = message.content_json.text
    if (
      typeof id === 'string' &&
      typeof text === 'string' &&
      !receipts.has(id)
    ) {
      receipts.set(id, text)
    }
  }
  return receipts
}

/**
 * 将历史客户端步骤与对应实际回执对齐并展开批次调用。
 * @param steps 原始步骤列表
 * @param receipts 调用 ID 到回执文本的映射
 */
export function replayClientSteps(
  steps: readonly AssistantStep[],
  receipts: ReadonlyMap<string, string>,
): AssistantStep[] {
  return steps.flatMap((step) => {
    if (step.kind !== 'client_tool' || step.state !== 'awaiting_client')
      return [step]
    const calls: unknown = step.input_json?.calls
    if (!Array.isArray(calls)) return [withReceipt(step, receipts)]
    const items: unknown[] = calls
    const expanded = items.flatMap((item) => legacyStep(step, item, receipts))
    return expanded.length === items.length && expanded.length > 0
      ? expanded
      : [step]
  })
}

/**
 * 将单条旧批次调用项转换为独立步骤并填充回执。
 * @param step 所属批次步骤
 * @param given 单个调用数据
 * @param receipts 调用 ID 到回执文本的映射
 */
function legacyStep(
  step: AssistantStep,
  given: unknown,
  receipts: ReadonlyMap<string, string>,
): AssistantStep[] {
  const call = objectOf(given)
  if (typeof call.call_id !== 'string' || typeof call.name !== 'string')
    return []
  return [
    withReceipt(
      {
        ...step,
        id: `${step.id}:${call.call_id}`,
        name: call.name,
        input_json: {
          call_id: call.call_id,
          arguments: objectOf(call.arguments),
        },
      },
      receipts,
    ),
  ]
}

/**
 * 按匹配的回执文本更新步骤状态、错误与输出。
 * @param step 目标步骤
 * @param receipts 调用 ID 到回执文本的映射
 */
function withReceipt(
  step: AssistantStep,
  receipts: ReadonlyMap<string, string>,
): AssistantStep {
  const id = step.input_json?.call_id
  const text = typeof id === 'string' ? receipts.get(id) : undefined
  if (text === undefined) return step
  const error = text.startsWith('失败：') ? text.slice('失败：'.length) : null
  const isCancelled = step.name === 'user.ask' && cancelledAnswer(text)
  return {
    ...step,
    state: error !== null ? 'failed' : isCancelled ? 'aborted' : 'succeeded',
    error,
    output_json: { body: text },
  }
}

/**
 * 判断回执文本是否表示用户取消回答。
 * @param text 回执文本
 */
function cancelledAnswer(text: string): boolean {
  try {
    const given: unknown = JSON.parse(text)
    return objectOf(given).is_cancelled === true
  } catch {
    return false
  }
}

/**
 * 将未知值安全复制为普通对象；非对象返回空对象。
 * @param given 待转换的值
 */
function objectOf(given: unknown): Record<string, unknown> {
  return typeof given === 'object' && given !== null && !Array.isArray(given)
    ? { ...given }
    : {}
}
