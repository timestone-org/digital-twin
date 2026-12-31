/** @fileoverview 2D 画布手势帧的指针认领与 Shift 锁轴纯函数契约测试。 */
import { describe, expect, it, vi } from 'vitest'

import {
  twin2dAxisLocked,
  twin2dClaimPointer,
} from '@/pages/Twin2dEditor/scripts/gestureFrame'
import type { Twin2dGestureFrame } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'

/**
 * 构造指针按下事件并返回事件及 stopPropagation 间谍。
 * @param button 鼠标按键编号
 */
function pointerDown(button: number) {
  const event = new PointerEvent('pointerdown', { button, bubbles: true })
  return { event, stop: vi.spyOn(event, 'stopPropagation') }
}

/**
 * 构造用于锁轴判断的移动手势帧。
 * @param dx 横向位移
 * @param dy 纵向位移
 * @param shift 是否按下 Shift 键
 */
function frameOf(dx: number, dy: number, shift: boolean): Twin2dGestureFrame {
  return {
    kind: 'move',
    from: { x: 0, y: 0 },
    to: { x: dx, y: dy },
    dx,
    dy,
    clientDx: dx,
    clientDy: dy,
    alt: false,
    shift,
    additive: false,
    moved: true,
  }
}

/** 验证不同鼠标按键是否由本层认领。 */
describe('这一按归不归本层接', () => {
  /** 验证左键会被认领并阻止事件继续冒泡。 */
  it('左键接下来，并且不再往上冒', () => {
    const { event, stop } = pointerDown(0)

    expect(twin2dClaimPointer(event)).toBe(true)
    expect(stop).toHaveBeenCalled()
  })

  /** 验证中键不被认领且保留事件冒泡。 */
  it('中键放过去——它归画布壳平移', () => {
    const { event, stop } = pointerDown(1)

    expect(twin2dClaimPointer(event)).toBe(false)
    expect(stop).not.toHaveBeenCalled()
  })

  /** 验证右键不被认领且保留事件冒泡。 */
  it('右键放过去——它留给上下文菜单', () => {
    const { event, stop } = pointerDown(2)

    expect(twin2dClaimPointer(event)).toBe(false)
    expect(stop).not.toHaveBeenCalled()
  })
})

/** 验证 Shift 键锁轴位移计算规则。 */
describe('Shift 锁轴', () => {
  /** 验证未按 Shift 时保留两轴原始位移。 */
  it('不按 Shift 时两轴原样带过去', () => {
    expect(twin2dAxisLocked(frameOf(30, 10, false))).toEqual({ dx: 30, dy: 10 })
  })

  /** 验证按下 Shift 且横向绝对位移更大时仅保留横向位移。 */
  it('按着 Shift 且横向更大时只走横向', () => {
    expect(twin2dAxisLocked(frameOf(30, 10, true))).toEqual({ dx: 30, dy: 0 })
  })

  /** 验证按下 Shift 且纵向绝对位移更大时仅保留纵向位移。 */
  it('按着 Shift 且纵向更大时只走纵向', () => {
    expect(twin2dAxisLocked(frameOf(10, 30, true))).toEqual({ dx: 0, dy: 30 })
  })

  /** 验证按下 Shift 且两轴位移相等时优先保留横向位移。 */
  it('两轴一样多时走横向，不留一个两边都动的中间态', () => {
    expect(twin2dAxisLocked(frameOf(20, -20, true))).toEqual({ dx: 20, dy: 0 })
  })
})
