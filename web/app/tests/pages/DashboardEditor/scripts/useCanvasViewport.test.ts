/**
 * @fileoverview 校验画布视口的倍率切换、指针锚点缩放、平移手势、监听清理与内容区尺寸换算行为。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import {
  viewportContentSize,
  type CanvasViewportView,
} from '@/pages/DashboardEditor/scripts/canvasViewport'
import { useCanvasViewport } from '@/pages/DashboardEditor/scripts/useCanvasViewport'

const DESIGN = { width: 1000, height: 500 } // 测试画布设计尺寸

/**
 * 挂载视口测试宿主并初始化视口控制器。
 *
 * @param initial 初始缩放倍率设置
 */
function mountViewport(initial: CanvasZoom = null) {
  const zoom = ref<CanvasZoom>(initial)
  const asked: number[] = []
  let view: CanvasViewportView | null = null
  const host = defineComponent({
    /** 初始化宿主组件并绑定视口控制逻辑。 */
    setup() {
      view = useCanvasViewport({
        design: () => DESIGN,
        zoom: () => zoom.value,
        onZoom: (next) => {
          asked.push(next)
          zoom.value = next
        },
      })
      const current = view
      return () =>
        h('div', { ref: current.viewportRef, onWheel: current.onWheel }, [
          h('div', { ref: current.stageRef }),
        ])
    },
  })
  const wrapper = mount(host, { attachTo: document.body })
  return { wrapper, zoom, asked, view: view as unknown as CanvasViewportView }
}

/**
 * 向窗口派发指定按键事件。
 *
 * @param type 事件类型
 * @param code 按键代码
 */
function key(type: string, code: string): void {
  window.dispatchEvent(new KeyboardEvent(type, { code }))
}

/** 缩放倍率切换行为。 */
describe('倍率换挡', () => {
  /** 验证未指定倍率时跟随适应窗口倍率。 */
  it('不给倍率就跟随适应窗口', () => {
    const { view, wrapper } = mountViewport(null)

    expect(view.effScale.value).toBe(view.fitScale.value)
    wrapper.unmount()
  })

  /** 验证指定倍率后按倍率计算占位尺寸与变换。 */
  it('给了倍率就按倍率铺开舞台的占位框', () => {
    const { view, wrapper } = mountViewport(2)

    expect(view.effScale.value).toBe(2)
    expect(view.wrapStyle.value.width).toBe('2000px')
    expect(view.stageStyle.value.transform).toBe('scale(2)')
    wrapper.unmount()
  })

  /** 验证过小倍率会被限制在合法最小区间内。 */
  it('倍率越界夹回合法区间，不把 0 当倍率去除', () => {
    const { view, wrapper } = mountViewport(0.01)

    expect(view.effScale.value).toBe(0.1)
    wrapper.unmount()
  })
})

/** 滚轮缩放与定位居中行为。 */
describe('滚轮缩放', () => {
  /** 验证未按修饰键的滚轮不触发倍率变化。 */
  it('不带 ⌘ / Ctrl 的滚轮留给画布自己滚，不改倍率', async () => {
    const { asked, wrapper } = mountViewport(1)

    await wrapper.trigger('wheel', { deltaY: -100 })

    expect(asked).toEqual([])
    wrapper.unmount()
  })

  /** 验证带修饰键滚轮缩放后保持指针所指坐标不变。 */
  it('⌘滚轮上抛新倍率，并把指针底下的设计坐标钉回原处', async () => {
    const { asked, wrapper } = mountViewport(1)

    await wrapper.trigger('wheel', {
      deltaY: -400,
      ctrlKey: true,
      clientX: 100,
      clientY: 50,
    })
    await nextTick()
    await nextTick()

    expect(asked[0]).toBeCloseTo(Math.E, 5)
    const element = wrapper.element as HTMLElement
    expect(element.scrollLeft).toBeCloseTo(100 * Math.E - 100, 3)
    expect(element.scrollTop).toBeCloseTo(50 * Math.E - 50, 3)
    wrapper.unmount()
  })

  /** 验证定位矩形时将其中心滚动到视口中心。 */
  it('居中某个矩形：把它的中心滚到视口中心', () => {
    const { view, wrapper } = mountViewport(2)

    view.centerOn({ left: 100, top: 0, width: 200, height: 100 })

    expect((wrapper.element as HTMLElement).scrollLeft).toBe(400)
    wrapper.unmount()
  })
})

/** 视口平移交互与监听生命周期行为。 */
describe('平移', () => {
  /** 验证未按空格时左键不进入平移模式。 */
  it('没按空格时左键不接管指针', () => {
    const { view, wrapper } = mountViewport(1)

    const taken = view.startPan(
      new MouseEvent('pointerdown', { button: 0 }) as PointerEvent,
    )

    expect(taken).toBe(false)
    wrapper.unmount()
  })

  /** 验证中键拖拽平移并在松开后停止滚动响应。 */
  it('中键拖拽平移，松手之后再动鼠标不再滚', () => {
    const { view, wrapper } = mountViewport(1)
    const element = wrapper.element as HTMLElement

    view.startPan(
      new MouseEvent('pointerdown', {
        button: 1,
        clientX: 40,
        clientY: 30,
      }) as PointerEvent,
    )
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 10, clientY: 10 }),
    )
    const moved = element.scrollLeft
    window.dispatchEvent(new MouseEvent('pointerup'))
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 0, clientY: 0 }),
    )

    expect(moved).toBe(30)
    expect(element.scrollLeft).toBe(30)
    wrapper.unmount()
  })

  /** 验证窗口失焦时自动退出空格平移模式。 */
  it('按住空格进平移态，失焦一律复位——不然切回来会卡住', () => {
    const { view, wrapper } = mountViewport(1)

    key('keydown', 'Space')
    const held = view.isPanMode.value
    window.dispatchEvent(new Event('blur'))

    expect(held).toBe(true)
    expect(view.isPanMode.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证平移空格事件阻止默认行为以免误触发焦点控件。 */
  it('平移用的空格吞掉默认动作，不再触发焦点上的按钮也不滚视口', () => {
    const { wrapper } = mountViewport(1)
    const down = new KeyboardEvent('keydown', {
      code: 'Space',
      cancelable: true,
    })
    const up = new KeyboardEvent('keyup', { code: 'Space', cancelable: true })

    window.dispatchEvent(down)
    window.dispatchEvent(up)

    expect(down.defaultPrevented).toBe(true)
    expect(up.defaultPrevented).toBe(true)
    wrapper.unmount()
  })

  /** 验证卸载后按键事件不再切换平移模式。 */
  it('卸载之后再按空格不再进平移态', () => {
    const { view, wrapper } = mountViewport(1)

    wrapper.unmount()
    key('keydown', 'Space')

    expect(view.isPanMode.value).toBe(false)
  })
})

/** 视口内容区尺寸换算行为。 */
describe('视口内容区换算', () => {
  /** 验证扣除内边距后得到非负内容尺寸。 */
  it('扣除工作区外围 padding 得到真实内容尺寸，不出现负数', () => {
    const element = document.createElement('div')
    element.style.padding = '36px 20px 20px'
    document.body.append(element)
    Object.defineProperty(element, 'clientWidth', {
      value: 1000,
      configurable: true,
    })
    Object.defineProperty(element, 'clientHeight', {
      value: 600,
      configurable: true,
    })

    expect(viewportContentSize(element)).toEqual({ width: 960, height: 544 })

    Object.defineProperty(element, 'clientWidth', {
      value: 10,
      configurable: true,
    })
    Object.defineProperty(element, 'clientHeight', {
      value: 10,
      configurable: true,
    })
    expect(viewportContentSize(element)).toEqual({ width: 0, height: 0 })
    element.remove()
  })
})
