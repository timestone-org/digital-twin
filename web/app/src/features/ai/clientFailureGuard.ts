/** @fileoverview 同一回合不重复执行已失败的同参数调用，拒绝仍生成实际回执。 */
import type { AssistantToolCall } from '@dt/contracts'
import { ActualToolReceiptError } from './toolReceipts'

/**
 * 创建同回合重复失败调用守卫，拦截已失败的同参数重试并生成实际回执。
 * @param dispatch 底层工具调用执行器
 * @param canSaveReceipts 当前是否允许保存实际工具回执
 */
export function clientFailureGuard(
  dispatch: (call: AssistantToolCall) => Promise<unknown>,
  canSaveReceipts: boolean,
) {
  const failed = new Set<string>()
  let repeated = false
  return {
    hasRepeated: () => repeated,
    stopsBefore: (call: AssistantToolCall, signal?: AbortSignal) =>
      signal?.aborted === true || (repeated && call.name.startsWith('mcp.')),
    dispatch: async (call: AssistantToolCall): Promise<unknown> => {
      if (!canSaveReceipts || call.name.startsWith('mcp.'))
        return dispatch(call)
      const signature = `${call.name}:${stableJson(call.arguments)}`
      if (repeated || failed.has(signature)) {
        const duplicate = failed.has(signature)
        repeated = true
        throw new ActualToolReceiptError({
          call_id: call.call_id,
          error: duplicate
            ? '相同参数的工具调用已失败，停止重复执行。'
            : '同批前序操作已停止，本操作未执行。',
          output: {
            ok: false,
            code: duplicate
              ? 'repeated_failed_call'
              : 'batch_stopped_after_repeat',
            execution: 'not_started',
            retryable: false,
            next_action:
              '先核对失败原因并修正参数或工作面；未知结果的写操作先读回核验。',
          },
        })
      }
      try {
        return await dispatch(call)
      } catch (error) {
        failed.add(signature)
        throw error
      }
    },
  }
}

/**
 * 将任意值序列化为键顺序稳定的 JSON 字符串。
 * @param value 待序列化的值
 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    const items: unknown[] = value
    return `[${items.map(stableJson).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const entries: [string, unknown][] = Object.entries(value)
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}
