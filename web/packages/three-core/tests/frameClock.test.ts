/**
 * @fileoverview 验证帧时钟的帧时长计算、异常间隔收敛与重置行为。
 */
import { describe, expect, it } from 'vitest'

import { MAX_FRAME_S, createFrameClock } from '../src/frameClock'

/** 验证帧时长计算与异常时间间隔边界。 */
describe('帧时长', () => {
  /** 验证首帧缺少上一帧时返回零时长。 */
  it('第一帧没有上一帧可比，按 0 算', () => {
    expect(createFrameClock().tick(1000)).toBe(0)
  })

  /** 验证后续帧返回相邻两次时刻差对应的秒数。 */
  it('第二帧起给出两次之间的秒数', () => {
    const clock = createFrameClock()
    clock.tick(1000)

    expect(clock.tick(1016)).toBeCloseTo(0.016)
  })

  /** 验证超大时间间隔会被截断至最大帧时长。 */
  it('切走再回来的那一大段被夹到上限', () => {
    const clock = createFrameClock()
    clock.tick(1000)

    expect(clock.tick(31000)).toBe(MAX_FRAME_S)
  })

  /** 验证时刻倒退时返回零时长而非负值。 */
  it('时刻倒流时按 0 算，不产出负时长', () => {
    const clock = createFrameClock()
    clock.tick(5000)

    expect(clock.tick(4000)).toBe(0)
  })

  /** 验证连续相同时间戳返回零时长。 */
  it('同一时刻连着来两次也是 0', () => {
    const clock = createFrameClock()
    clock.tick(1000)

    expect(clock.tick(1000)).toBe(0)
  })
})

/** 验证帧时钟重置后的计时行为。 */
describe('重新计时', () => {
  /** 验证重置后下一帧重新作为首帧返回零时长。 */
  it('reset 之后下一帧重新按第一帧算', () => {
    const clock = createFrameClock()
    clock.tick(1000)
    clock.reset()

    expect(clock.tick(9000)).toBe(0)
  })
})
