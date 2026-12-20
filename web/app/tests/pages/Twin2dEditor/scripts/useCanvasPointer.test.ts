/**
 * @fileoverview 画布指针手势状态机的单元测试，覆盖手势提交节奏、终止语义与监听清理。
 */
import type { Pt } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, shallowRef } from 'vue'

import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type {
  Twin2dCanvasPointer,
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureKind,
  Twin2dGestureSpec,
} from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type { Twin2dClientPoint } from '@/pages/Twin2dEditor/scripts/viewportOps'

/** 手势事件与提交次数记录器接口。 */
interface Recorder {
  moves: Twin2dGestureFrame[]
  ends: Twin2dGestureEnd[]
  commits: number
  last: Twin2dGestureFrame | null
}

/**
 * 恒等坐标映射，直接将客户端坐标视为设计坐标。
 * @param at 客户端指针坐标
 */
function identity(at: Twin2dClientPoint): Pt {
  return { x: at.clientX, y: at.clientY }
}

/** 创建空的手势记录器。 */
function recorder(): Recorder {
  return { moves: [], ends: [], commits: 0, last: null }
}

/**
 * 构造绑定到记录器的手势配置对象。
 * @param rec 手势记录器
 * @param event 起始指针事件
 * @param kind 手势类型
 */
function specOf(
  rec: Recorder,
  event: PointerEvent,
  kind: Twin2dGestureKind = 'move',
): Twin2dGestureSpec {
  return {
    kind,
    event,
    onMove: (frame) => {
      rec.moves.push(frame)
    },
    onEnd: (frame, end) => {
      rec.ends.push(end)
      rec.last = frame
      if (end !== 'cancelled') rec.commits += 1
    },
  }
}

/**
 * 挂载宿主组件并返回指针手势控制器实例。
 * @param toDesign 客户端坐标到设计坐标的映射函数
 */
function mountPointer(
  toDesign: (at: Twin2dClientPoint) => Pt | null = identity,
): { wrapper: ReturnType<typeof mount>; pointer: Twin2dCanvasPointer } {
  const holder = shallowRef<Twin2dCanvasPointer | null>(null)
  const host = defineComponent({
    /** 初始化画布指针手势状态机并渲染占位节点。 */
    setup() {
      holder.value = useCanvasPointer({ toDesign })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  const pointer = holder.value
  if (pointer === null) throw new Error('手势状态机没装上')
  return { wrapper, pointer }
}

/**
 * 构造指针按下事件测试夹具。
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 * @param init 附加事件初始化选项
 */
function down(x: number, y: number, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent('pointerdown', { clientX: x, clientY: y, ...init })
}

/**
 * 在 window 上派发指定类型的指针事件。
 * @param type 指针事件类型
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 * @param init 附加事件初始化选项
 */
function fire(
  type: 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
  init: PointerEventInit = {},
): void {
  window.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, ...init }),
  )
}

/** 验证单次手势的位移计算、阈值判定、修饰键透传与提交时机。 */
describe('一手势一步撤销', () => {
  /** 验证连续移动过程仅在指针抬起时触发一次提交。 */
  it('拖过几十帧也只在松手那一下落一次 commit', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    for (let step = 1; step <= 50; step += 1) fire('pointermove', step, step)

    expect(rec.moves).toHaveLength(50)
    expect(rec.commits).toBe(0)

    fire('pointerup', 50, 50)

    expect(rec.ends).toEqual(['done'])
    expect(rec.commits).toBe(1)
    wrapper.unmount()
  })

  /** 验证起始帧位移为零且尚未进入拖动状态。 */
  it('起手那一帧两种位移都是零，也还没算「拖过」', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(30, 40)))

    expect(pointer.frame.value).toMatchObject({
      kind: 'move',
      from: { x: 30, y: 40 },
      to: { x: 30, y: 40 },
      dx: 0,
      dy: 0,
      clientDx: 0,
      clientDy: 0,
      moved: false,
    })
    wrapper.unmount()
  })

  /** 验证移动帧携带相对起点的设计位移。 */
  it('每一帧都带着相对起手点的位移', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(10, 10)))
    fire('pointermove', 40, 30)

    expect(rec.moves[0]).toMatchObject({ dx: 30, dy: 20, moved: true })
    wrapper.unmount()
  })

  /** 验证超出阈值后标记为已拖动且拖回原点仍保持拖动标记。 */
  it('挪出阈值才算拖过，而且拖回原点也不再变回点击', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    fire('pointermove', 2, 0)

    expect(rec.moves[0]?.moved).toBe(false)

    fire('pointermove', 40, 0)
    fire('pointermove', 0, 0)

    expect(rec.moves[2]?.moved).toBe(true)
    wrapper.unmount()
  })

  /** 验证平移手势仅报告屏幕位移而不产生设计位移。 */
  it('平移画布只认屏幕位移：设计位移全程是零', () => {
    /** 返回固定设计坐标以验证平移手势仅依赖屏幕位移。 */
    const anchored = (): Pt => ({ x: 500, y: 500 })
    const { wrapper, pointer } = mountPointer(anchored)
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0), 'pan'))
    fire('pointermove', 80, 60)

    expect(rec.moves[0]).toMatchObject({ dx: 0, dy: 0 })
    expect(rec.moves[0]).toMatchObject({ clientDx: 80, clientDy: 60 })
    wrapper.unmount()
  })

  /** 验证移动帧透传修饰键状态并统一识别加选键。 */
  it('修饰键逐帧带上，Ctrl 与 ⌘ 都算加选', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0), 'marquee'))
    fire('pointermove', 20, 20, { altKey: true, ctrlKey: true })
    fire('pointermove', 30, 30, { shiftKey: true, metaKey: true })

    expect(rec.moves[0]).toMatchObject({ alt: true, additive: true })
    expect(rec.moves[1]).toMatchObject({ shift: true, additive: true })
    wrapper.unmount()
  })
})

/** 验证手势取消、结束及新旧手势切换的收场语义。 */
describe('收场', () => {
  /** 验证 pointercancel 事件会取消手势且不触发提交。 */
  it('系统抢走指针时按撤算，一次 commit 都不落', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    fire('pointermove', 30, 30)
    fire('pointercancel', 30, 30)

    expect(rec.ends).toEqual(['cancelled'])
    expect(rec.commits).toBe(0)
    expect(pointer.frame.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证主动调用取消方法时按取消结束并清空当前手势。 */
  it('主动收场也按撤算', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    pointer.cancel()

    expect(rec.ends).toEqual(['cancelled'])
    expect(pointer.kind.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证无活动手势时调用取消为空操作。 */
  it('没有手势时收场是一次空动作', () => {
    const { wrapper, pointer } = mountPointer()

    pointer.cancel()

    expect(pointer.frame.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证手势结束后继续移动指针不再派发帧事件。 */
  it('松手之后再动指针不再有帧', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    fire('pointerup', 10, 10)
    fire('pointermove', 90, 90)

    expect(rec.moves).toEqual([])
    expect(rec.ends).toEqual(['done'])
    wrapper.unmount()
  })

  /** 验证启动新手势时会以中断方式收尾旧手势并提交旧手势。 */
  it('上一次还没收场就起下一手势时，前一次按被顶掉收并照样 commit', () => {
    const { wrapper, pointer } = mountPointer()
    const first = recorder()
    const second = recorder()

    pointer.start(specOf(first, down(0, 0)))
    fire('pointermove', 20, 20)
    pointer.start(specOf(second, down(100, 100), 'marquee'))
    fire('pointermove', 120, 130)

    expect(first.ends).toEqual(['interrupted'])
    expect(first.commits).toBe(1)
    expect(first.moves).toHaveLength(1)
    expect(second.moves).toHaveLength(1)
    expect(pointer.kind.value).toBe('marquee')
    wrapper.unmount()
  })
})

/** 验证组件卸载时的手势收尾与全局事件清理。 */
describe('卸载', () => {
  /** 验证手势进行中卸载会以中断结束并补交一次提交。 */
  it('拖到一半被卸载时补一次收场，改动照样落一次 commit', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    fire('pointermove', 30, 20)
    wrapper.unmount()

    expect(rec.ends).toEqual(['interrupted'])
    expect(rec.commits).toBe(1)
    expect(rec.last).toMatchObject({ dx: 30, dy: 20 })
  })

  /** 验证卸载后不再响应 window 上的指针事件。 */
  it('卸载之后 window 上再动指针一声不响', () => {
    const { wrapper, pointer } = mountPointer()
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    wrapper.unmount()
    fire('pointermove', 40, 40)
    fire('pointerup', 40, 40)

    expect(rec.moves).toEqual([])
    expect(rec.ends).toEqual(['interrupted'])
    expect(pointer.frame.value).toBeNull()
  })

  /** 验证未发起手势时卸载不会触发结束回调。 */
  it('没起过手势的卸载不回调任何一次收场', () => {
    const { wrapper, pointer } = mountPointer()

    wrapper.unmount()

    expect(pointer.frame.value).toBeNull()
  })
})

/** 验证坐标映射暂不可用时的容错行为。 */
describe('舞台还没挂上', () => {
  /** 验证起点无法映射时不启动手势且不注册监听。 */
  it('起点算不出来时手势不起，也不挂监听', () => {
    const { wrapper, pointer } = mountPointer(() => null)
    const rec = recorder()

    const started = pointer.start(specOf(rec, down(0, 0)))
    fire('pointermove', 10, 10)

    expect(started).toBe(false)
    expect(rec.moves).toEqual([])
    expect(pointer.kind.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证移动中途无法映射时保持上一帧设计坐标。 */
  it('手势中途算不出设计坐标时沿用上一帧的落点，不产出 NaN', () => {
    let live = true
    const { wrapper, pointer } = mountPointer((at) =>
      live ? identity(at) : null,
    )
    const rec = recorder()

    pointer.start(specOf(rec, down(0, 0)))
    fire('pointermove', 10, 10)
    live = false
    fire('pointermove', 30, 30)

    expect(rec.moves[1]).toMatchObject({
      to: { x: 10, y: 10 },
      dx: 10,
      clientDx: 30,
    })
    wrapper.unmount()
  })
})
