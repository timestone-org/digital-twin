/** @fileoverview 模块行点击联动事件上抛的公共工具。 */
import type { InteractionEvent } from '@dt/contracts'

/** 模块联动事件 emit 函数类型。 */
export type InteractionEmit = (
  name: 'interaction',
  payload: InteractionEvent,
) => void

/**
 * 创建行点击联动事件上抛函数，空值不上抛。
 * @param emit 模块的联动事件发射函数
 */
export function rowClickEmitter(
  emit: InteractionEmit,
): (value: string) => void {
  return (value: string) => {
    if (value !== '') emit('interaction', { event: 'click', value })
  }
}
