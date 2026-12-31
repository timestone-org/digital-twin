/**
 * @fileoverview 验证框选手势的按键接管条件、选框绘制规则、抬起结算与中断清理契约。
 */
import { afterEach, describe, expect, it } from 'vitest'

import { MarqueeGesture } from '../src/marqueeGesture'
import type { ScreenRect } from '../src/marqueeSelect'

const hosts: HTMLElement[] = []

/** 创建挂载至文档的框选手势测试夹具。 */
function setup() {
  const host = document.createElement('div')
  document.body.append(host)
  hosts.push(host)
  const finished: ScreenRect[] = []
  const gesture = new MarqueeGesture({
    host: () => host,
    onFinish: (rect) => finished.push(rect),
  })
  return { gesture, host, finished }
}

/**
 * 构造指定坐标的指针事件。
 * @param x 指针横坐标
 * @param y 指针纵坐标
 * @param init 附加事件初始化选项
 */
function pointer(
  x: number,
  y: number,
  init: PointerEventInit = {},
): PointerEvent {
  return new PointerEvent('pointerdown', {
    clientX: x,
    clientY: y,
    button: 0,
    ...init,
  })
}

/**
 * 查询宿主容器内当前的选框元素。
 * @param host 手势宿主容器
 */
function boxIn(host: HTMLElement): HTMLElement | null {
  return host.querySelector('[data-test="twin-marquee"]')
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove()
})

/** 验证框选手势的按键与修饰键接管条件。 */
describe('接管条件', () => {
  /** 验证按住 Shift 时接管手势并进入激活态。 */
  it('按住 Shift 才接管', () => {
    const { gesture } = setup()

    expect(gesture.down(pointer(0, 0, { shiftKey: true }))).toBe(true)
    expect(gesture.isActive).toBe(true)
  })

  /** 验证未按 Shift 时不接管指针事件。 */
  it('没按 Shift 时不接管', () => {
    const { gesture } = setup()

    expect(gesture.down(pointer(0, 0))).toBe(false)
    expect(gesture.isActive).toBe(false)
  })

  /** 验证右键按下时不接管手势。 */
  it('右键不接管', () => {
    const { gesture } = setup()

    expect(gesture.down(pointer(0, 0, { shiftKey: true, button: 2 }))).toBe(
      false,
    )
  })
})

/** 验证拖拽过程中的选框元素绘制与样式规则。 */
describe('画框', () => {
  /** 验证拖拽超过阈值后渲染选框元素。 */
  it('拖开之后画出框来', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))

    gesture.move(pointer(120, 90, { shiftKey: true }))

    expect(boxIn(host)).not.toBeNull()
  })

  /** 验证选框元素忽略指针事件以保持拖拽连续性。 */
  it('框不吃指针事件', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))

    gesture.move(pointer(120, 90, { shiftKey: true }))

    expect(boxIn(host)?.style.pointerEvents).toBe('none')
  })

  /** 验证极小拖拽位移不显示选框。 */
  it('只动了一两像素时还不画，免得点一下闪一个方块', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))

    gesture.move(pointer(12, 11, { shiftKey: true }))

    expect(boxIn(host)).toBeNull()
  })

  /** 验证反向拖拽也能计算出正确的正尺寸选框。 */
  it('反着拖也画得出来', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(200, 200, { shiftKey: true }))

    gesture.move(pointer(50, 50, { shiftKey: true }))

    expect(boxIn(host)?.style.width).toBe('150px')
  })
})

/** 验证指针抬起时的区域回调与清理行为。 */
describe('松手', () => {
  /** 验证有效框选松手时回调选区矩形。 */
  it('交出框住的那块区域', () => {
    const { gesture, finished } = setup()
    gesture.down(pointer(10, 20, { shiftKey: true }))

    const handled = gesture.up(pointer(110, 220, { shiftKey: true }))

    expect(handled).toBe(true)
    expect(finished).toEqual([{ left: 10, top: 20, width: 100, height: 200 }])
  })

  /** 验证尺寸过小的选框视为抖动且不触发完成回调。 */
  it('太小的框当手抖，不去选一片', () => {
    const { gesture, finished } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))

    const handled = gesture.up(pointer(12, 12, { shiftKey: true }))

    expect(handled).toBe(false)
    expect(finished).toEqual([])
  })

  /** 验证未进入框选态时忽略指针抬起事件。 */
  it('没接管过的松手不当框选', () => {
    const { gesture, finished } = setup()

    expect(gesture.up(pointer(100, 100))).toBe(false)
    expect(finished).toEqual([])
  })

  /** 验证松手结束后从容器移除选框元素。 */
  it('松手后框从页面上摘掉', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))
    gesture.move(pointer(120, 90, { shiftKey: true }))

    gesture.up(pointer(120, 90, { shiftKey: true }))

    expect(boxIn(host)).toBeNull()
  })
})

/** 验证手势取消、卸载及宿主缺失时的清理与容错行为。 */
describe('中断', () => {
  /** 验证取消手势时移除选框并复位激活态。 */
  it('取消时把框收掉', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))
    gesture.move(pointer(120, 90, { shiftKey: true }))

    gesture.cancel()

    expect(boxIn(host)).toBeNull()
    expect(gesture.isActive).toBe(false)
  })

  /** 验证卸载手势控制器时清理选框元素。 */
  it('卸载时同样收掉', () => {
    const { gesture, host } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))
    gesture.move(pointer(120, 90, { shiftKey: true }))

    gesture.dispose()

    expect(boxIn(host)).toBeNull()
  })

  /** 验证取消后的指针抬起不再回调框选区域。 */
  it('取消之后的松手不再交出区域', () => {
    const { gesture, finished } = setup()
    gesture.down(pointer(10, 10, { shiftKey: true }))
    gesture.cancel()

    gesture.up(pointer(200, 200, { shiftKey: true }))

    expect(finished).toEqual([])
  })

  /** 验证宿主容器缺失时移动不报错且松手仍正常结算选区。 */
  it('宿主没了也不炸，且松手照常交出区域', () => {
    const finished: ScreenRect[] = []
    const gesture = new MarqueeGesture({
      host: () => null,
      onFinish: (rect) => finished.push(rect),
    })
    gesture.down(pointer(10, 10, { shiftKey: true }))

    expect(() =>
      gesture.move(pointer(120, 90, { shiftKey: true })),
    ).not.toThrow()
    gesture.up(pointer(120, 90, { shiftKey: true }))

    expect(finished).toHaveLength(1)
    gesture.dispose()
  })
})
