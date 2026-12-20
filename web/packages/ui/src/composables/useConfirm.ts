/**
 * @fileoverview 全局二次确认请求管理，供宿主组件渲染确认弹层并由业务侧等待结果。
 */

import {
  readonly,
  ref,
  shallowReadonly,
  shallowRef,
  type DeepReadonly,
  type Ref,
} from 'vue'

/** 二次确认请求配置。 */
export interface DtConfirmRequest {
  title?: string
  /** 说明操作后果与可撤销性的确认正文。 */
  message: string
  confirmText?: string
  cancelText?: string
  /** 是否将确认操作标识为危险样式。 */
  danger?: boolean
}

/** 队列中等待处理的确认请求记录。 */
interface PendingConfirm extends DtConfirmRequest {
  id: number
  settle: (confirmed: boolean) => void
}

const pending = ref<PendingConfirm | null>(null)
const anchor = shallowRef<HTMLElement | null>(null)
let sequence = 0

/**
 * 结束当前待处理的确认请求并清空状态。
 * @param confirmed 用户是否确认操作
 */
function settle(confirmed: boolean): void {
  const current = pending.value
  if (current === null) return
  pending.value = null
  anchor.value = null
  current.settle(confirmed)
}

/** 二次确认组合式函数对外暴露的接口。 */
interface ConfirmApi {
  pending: DeepReadonly<Ref<PendingConfirm | null>>
  anchor: Readonly<Ref<HTMLElement | null>>
  /** 发起确认请求并返回用户是否确认。 */
  ask: (request: DtConfirmRequest, trigger?: HTMLElement) => Promise<boolean>
  resolve: (confirmed: boolean) => void
}

/** 获取全局二次确认状态与操作方法。 */
export function useConfirm(): ConfirmApi {
  /**
   * 发起新的二次确认请求并在用户关闭或确认后返回结果。
   * @param request 确认请求配置
   * @param trigger 可选的触发元素引用
   */
  function ask(
    request: DtConfirmRequest,
    trigger?: HTMLElement,
  ): Promise<boolean> {
    settle(false)
    anchor.value = trigger ?? null
    return new Promise<boolean>((done) => {
      sequence += 1
      pending.value = { ...request, id: sequence, settle: done }
    })
  }

  return {
    pending: readonly(pending),
    anchor: shallowReadonly(anchor),
    ask,
    resolve: settle,
  }
}
