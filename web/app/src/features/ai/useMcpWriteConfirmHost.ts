/** @fileoverview 全局 MCP 写入确认宿主状态管理，负责接收、决策、完成与清理待确认请求。 */
import { onBeforeUnmount, shallowRef, type ShallowRef } from 'vue'
import type { AssistantMcpWritePrepare } from '@dt/contracts'

import {
  clearMcpWriteConfirmHandler,
  setMcpWriteConfirmHandler,
  type McpWriteConfirmHandler,
} from './mcpWriteBridge'

/** 待用户确认或提交中的 MCP 写入状态。 */
interface PendingWrite {
  request: AssistantMcpWritePrepare
  isSubmitting: boolean
  error: string | null
  choose: (confirmed: boolean) => void
}

/** 管理全局 MCP 写入确认弹窗的状态与宿主桥接注册。 */
export function useMcpWriteConfirmHost() {
  const pending = shallowRef<PendingWrite | null>(null)
  let attached = true
  /**
   * 展示新的写入确认请求并返回决策句柄。
   * @param request 待确认的写入请求
   * @param signal 外部取消信号
   */
  const present: McpWriteConfirmHandler = (request, signal) => {
    const current = pending.value
    if (current !== null && (current.error === null || current.isSubmitting)) {
      return { decision: Promise.resolve(false), complete: () => undefined }
    }
    let chosen = false
    let resolve: ((confirmed: boolean) => void) | null = null
    const decision = new Promise<boolean>((done) => {
      resolve = done
    })
    /** 因外部取消信号拒绝当前确认请求。 */
    const abort = () => choose(false)
    /**
     * 提交用户确认或拒绝决策。
     * @param confirmed 是否确认执行写入
     */
    function choose(confirmed: boolean): void {
      if (chosen) return
      chosen = true
      signal?.removeEventListener('abort', abort)
      if (attached && pending.value !== null) {
        pending.value = { ...pending.value, isSubmitting: true }
      }
      resolve?.(confirmed)
    }
    pending.value = { request, isSubmitting: false, error: null, choose }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) choose(false)
    return {
      decision,
      complete: (error) => {
        if (!attached || pending.value?.request !== request) return
        pending.value =
          error === null
            ? null
            : { ...pending.value, error, isSubmitting: false }
      },
    }
  }
  setMcpWriteConfirmHandler(present)
  onBeforeUnmount(() => {
    attached = false
    pending.value?.choose(false)
    clearMcpWriteConfirmHandler(present)
  })

  return {
    pending,
    choose: (confirmed: boolean) => choosePending(pending, confirmed),
  }
}

/**
 * 响应当前待确认写入的用户选择或关闭失败提示。
 * @param pending 待确认写入状态引用
 * @param confirmed 是否确认执行写入
 */
function choosePending(
  pending: ShallowRef<PendingWrite | null>,
  confirmed: boolean,
): void {
  const current = pending.value
  if (current === null || current.isSubmitting) return
  if (current.error !== null) {
    pending.value = null
    return
  }
  current.choose(confirmed)
}
