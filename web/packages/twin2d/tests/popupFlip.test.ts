/**
 * @fileoverview 悬浮卡避让几何测试，验证越界翻转、边界比较、重叠保持与箭头镜像偏移。
 */
import { describe, expect, it } from 'vitest'

import { mirroredChildOffset, popupFlipOffset } from '../src/popupFlip'

const BOUNDS = { start: 0, end: 600 } // 测试舞台范围

/** 验证悬浮卡避让偏移计算规则。 */
describe('popupFlipOffset', () => {
  /** 验证下方越界时翻至节点上方并保留间距。 */
  it('朝下的卡片越过舞台下沿时翻到节点上方，间距原样保留', () => {
    const dy = popupFlipOffset(
      { start: 500, end: 560 },
      { start: 570, end: 650 },
      BOUNDS,
    )
    expect(dy).toBe(410 - 570)
  })

  /** 验证上方越界时翻至节点下方并保留间距。 */
  it('朝上的卡片越过舞台上沿时翻到节点下方', () => {
    const dy = popupFlipOffset(
      { start: 20, end: 80 },
      { start: -70, end: 10 },
      BOUNDS,
    )
    expect(dy).toBe(90 - -70)
  })

  /** 验证未越界时返回空偏移。 */
  it('放得下就不动', () => {
    expect(
      popupFlipOffset(
        { start: 100, end: 160 },
        { start: 170, end: 250 },
        BOUNDS,
      ),
    ).toBeNull()
  })

  /** 验证双侧均越界时选择越界量更小的一侧。 */
  it('两边都放不下时留在越得少的那边', () => {
    const small = { start: 0, end: 100 }
    expect(
      popupFlipOffset({ start: 50, end: 70 }, { start: 80, end: 160 }, small),
    ).toBe(-120)
    expect(
      popupFlipOffset({ start: 0, end: 20 }, { start: 30, end: 110 }, small),
    ).toBeNull()
  })

  /** 验证与节点区间重叠的图元不执行翻转。 */
  it('压在节点身上的图元没有另一侧，不翻', () => {
    expect(
      popupFlipOffset(
        { start: 500, end: 560 },
        { start: 540, end: 620 },
        BOUNDS,
      ),
    ).toBeNull()
  })
})

/** 验证翻转后子元素镜像偏移计算。 */
describe('mirroredChildOffset', () => {
  /** 验证贴近上沿的子元素镜像至下沿。 */
  it('贴上沿的箭头对折到下沿', () => {
    expect(mirroredChildOffset(80, -4, 8)).toBe(76 - -4)
  })
})
