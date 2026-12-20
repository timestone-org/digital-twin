/**
 * @fileoverview 行点击事件上抛辅助函数的契约测试。
 */
import { describe, expect, it, vi } from 'vitest'

import {
  rowClickEmitter,
  type InteractionEmit,
} from '../../src/shared/interaction'

/** 校验行点击联动事件上抛器的行为。 */
describe('rowClickEmitter', () => {
  /** 验证非空值点击会上抛包含值的 click 事件。 */
  it('带值的点击上抛 click 事件', () => {
    const emit = vi.fn<InteractionEmit>()

    rowClickEmitter(emit)('1 号泵')

    expect(emit).toHaveBeenCalledWith('interaction', {
      event: 'click',
      value: '1 号泵',
    })
  })

  /** 验证空字符串点击不上抛事件。 */
  it('空值不上抛', () => {
    const emit = vi.fn<InteractionEmit>()

    rowClickEmitter(emit)('')

    expect(emit).not.toHaveBeenCalled()
  })

  /** 验证连续点击会逐次触发事件上抛。 */
  it('每次点击各上抛一次', () => {
    const emit = vi.fn<InteractionEmit>()
    const onRowClick = rowClickEmitter(emit)

    onRowClick('甲')
    onRowClick('乙')

    expect(emit).toHaveBeenCalledTimes(2)
  })
})
