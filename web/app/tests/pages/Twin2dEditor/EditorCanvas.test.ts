/** @fileoverview EditorCanvas 组件的视口取景、缩放、平移、插槽与样式拖放契约测试。 */
import { Twin2dIconSprite, normalizeCanvas } from '@dt/twin2d'
import type { Pt } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'

import EditorCanvas from '@/pages/Twin2dEditor/components/EditorCanvas.vue'
import { TWIN_2D_STYLE_DRAG_MIME } from '@/pages/Twin2dEditor/scripts/paletteDrag'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureSpec,
} from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import {
  fitView,
  toDesignPoint,
} from '@/pages/Twin2dEditor/scripts/viewportOps'
import type {
  Twin2dViewBox,
  Twin2dViewport,
} from '@/pages/Twin2dEditor/scripts/viewportOps'

// 非方形测试画布配置
const CANVAS = normalizeCanvas({
  width: 400,
  height: 200,
  grid: 20,
  showGrid: true,
})

const BOX: Twin2dViewBox = { width: 800, height: 600 } // 测试容器尺寸

/** 画布插槽暴露的视口与手势接口。 */
interface CanvasApi {
  view: Twin2dViewport
  toDesign: (at: { clientX: number; clientY: number }) => Pt | null
  toLocal: (design: Pt) => Pt
  startGesture: (spec: Twin2dGestureSpec) => boolean
}

/** 持有插槽接口引用的容器对象。 */
interface ApiHolder {
  api: CanvasApi | null
}

/** 手势回调帧与结束原因记录接口。 */
interface Recorder {
  frames: Twin2dGestureFrame[]
  ends: Twin2dGestureEnd[]
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * 挂载编辑器画布组件。
 * @param box 容器尺寸
 * @param panMode 是否启用手型平移模式
 */
function mountCanvas(box: Twin2dViewBox | null = BOX, panMode = false) {
  return mount(EditorCanvas, {
    props: { canvas: CANVAS, hostSize: box, panMode },
  })
}

/** 编辑器画布组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountCanvas>

/**
 * 获取画布已广播的全部视口记录。
 * @param wrapper 组件挂载包装器
 */
function views(wrapper: Wrapper): Twin2dViewport[] {
  const events = wrapper.emitted<[Twin2dViewport]>('viewChange') ?? []
  return events.map((args) => args[0])
}

/**
 * 获取画布最近一次广播的视口状态。
 * @param wrapper 组件挂载包装器
 */
function lastView(wrapper: Wrapper): Twin2dViewport {
  const last = views(wrapper).at(-1)
  if (last === undefined) throw new Error('视口一次都没广播')
  return last
}

/**
 * 读取舞台容器的内联样式字符串。
 * @param wrapper 组件挂载包装器
 */
function stageStyleOf(wrapper: Wrapper): string {
  return wrapper.get('[data-test="canvas-stage"]').attributes('style') ?? ''
}

/**
 * 在画布宿主上触发 pointerdown 事件。
 * @param wrapper 组件挂载包装器
 * @param button 鼠标按键编号
 * @param at 按下坐标
 */
async function press(
  wrapper: Wrapper,
  button: number,
  at: { x: number; y: number } = { x: 100, y: 100 },
): Promise<void> {
  await wrapper.get('[data-test="canvas-host"]').trigger('pointerdown', {
    button,
    clientX: at.x,
    clientY: at.y,
  })
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param x 横坐标
 * @param y 纵坐标
 */
function fire(
  type: 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
): void {
  window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y }))
}

/** 测试用拖拽传输对象接口。 */
interface FakeTransfer {
  types: string[]
  dropEffect: string
  getData: (mime: string) => string
}

/**
 * 构造包含样式标识的拖拽传输对象。
 * @param styleId 样式标识载荷
 * @param mime 载荷 MIME 类型
 */
function styleTransfer(
  styleId: string,
  mime: string = TWIN_2D_STYLE_DRAG_MIME,
): FakeTransfer {
  return {
    types: [mime],
    dropEffect: 'none',
    getData: (key: string) => (key === mime ? styleId : ''),
  }
}

/**
 * 在画布宿主上派发拖拽事件并返回事件对象。
 * @param wrapper 组件挂载包装器
 * @param type 拖拽事件类型
 * @param transfer 拖拽传输对象
 * @param at 客户端坐标
 */
function drag(
  wrapper: Wrapper,
  type: 'dragenter' | 'dragover' | 'drop',
  transfer: FakeTransfer,
  at: { x: number; y: number },
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  Object.defineProperty(event, 'clientX', { value: at.x })
  Object.defineProperty(event, 'clientY', { value: at.y })
  const host: Element = wrapper.get('[data-test="canvas-host"]').element
  host.dispatchEvent(event)
  return event
}

/** 验证画布壳中图标精灵宿主的挂载次数。 */
describe('sprite 宿主', () => {
  /** 验证图标精灵宿主在画布内仅挂载一次。 */
  it('画布里挂了一次，且只挂一次', () => {
    const wrapper = mountCanvas()

    expect(wrapper.findAllComponents(Twin2dIconSprite)).toHaveLength(1)
  })
})

/** 验证画布自动取景与适应视口请求的行为。 */
describe('取景', () => {
  /** 验证首次获得容器尺寸时自动执行取景。 */
  it('头一次量到容器就自动取一次景', () => {
    const wrapper = mountCanvas()

    expect(lastView(wrapper)).toEqual(fitView(CANVAS, BOX))
    expect(stageStyleOf(wrapper)).toContain('width: 400px')
  })

  /** 验证用户操作前容器变大时重新自动取景。 */
  it('容器在用户动手之前变大时重新取景，图不缩在角上', async () => {
    const wrapper = mountCanvas({ width: 300, height: 200 })

    await wrapper.setProps({ hostSize: { width: 1000, height: 800 } })

    expect(lastView(wrapper)).toEqual(
      fitView(CANVAS, { width: 1000, height: 800 }),
    )
  })

  /** 验证用户手动缩放后容器尺寸变化不覆盖视口。 */
  it('用户缩放过之后容器再变大不动视口', async () => {
    const wrapper = mountCanvas({ width: 300, height: 200 })
    await wrapper.get('[data-test="canvas-host"]').trigger('wheel', {
      deltaY: -100,
      clientX: 100,
      clientY: 100,
    })
    const adjusted = lastView(wrapper)

    await wrapper.setProps({ hostSize: { width: 1000, height: 800 } })

    expect(lastView(wrapper)).toEqual(adjusted)
  })

  /** 验证容器为零尺寸时不取景且不产生 NaN。 */
  it('容器 0×0 时既不取景也不产出 NaN', () => {
    const wrapper = mountCanvas({ width: 0, height: 0 })

    expect(wrapper.emitted('viewChange')).toBeUndefined()
    expect(stageStyleOf(wrapper)).not.toContain('NaN')
    expect(stageStyleOf(wrapper)).toContain('scale(1)')
  })

  /** 验证外部触发适应请求时重新执行取景。 */
  it('「适应」信号每加一次就重新取一次景', async () => {
    const wrapper = mountCanvas()
    await wrapper.get('[data-test="canvas-host"]').trigger('wheel', {
      deltaY: -100,
      clientX: 300,
      clientY: 200,
    })
    expect(lastView(wrapper)).not.toEqual(fitView(CANVAS, BOX))

    await wrapper.setProps({ fitRequest: 1 })

    expect(lastView(wrapper)).toEqual(fitView(CANVAS, BOX))
  })
})

/** 验证画布缩放方法的锚点保持契约。 */
describe('缩放', () => {
  /** 验证倍增缩放保持视口中心对应的设计坐标不变。 */
  it('工具栏那一档锚在视口正中，正中底下的设计坐标一动不动', () => {
    const wrapper = mountCanvas()
    const center = { x: BOX.width / 2, y: BOX.height / 2 }
    const before = toDesignPoint(lastView(wrapper), center)

    wrapper.vm.zoomBy(2)

    const after = lastView(wrapper)
    expect(after.scale).toBeCloseTo(fitView(CANVAS, BOX).scale * 2)
    expect(toDesignPoint(after, center).x).toBeCloseTo(before.x)
    expect(toDesignPoint(after, center).y).toBeCloseTo(before.y)
  })

  /** 验证滚轮缩放保持指针位置对应的设计坐标不变。 */
  it('滚轮以指针为锚：锚点底下的设计坐标一动不动', async () => {
    const wrapper = mountCanvas()
    const anchor = { x: 300, y: 200 }
    const before = toDesignPoint(lastView(wrapper), anchor)

    await wrapper.get('[data-test="canvas-host"]').trigger('wheel', {
      deltaY: -100,
      clientX: anchor.x,
      clientY: anchor.y,
    })

    const after = lastView(wrapper)
    expect(after.scale).toBeGreaterThan(fitView(CANVAS, BOX).scale)
    expect(toDesignPoint(after, anchor).x).toBeCloseTo(before.x)
    expect(toDesignPoint(after, anchor).y).toBeCloseTo(before.y)
  })
})

/** 验证中键及手型模式下的画布平移契约。 */
describe('平移', () => {
  /** 验证中键拖动仅更新平移偏移并保持缩放不变。 */
  it('中键拖动只挪视口，倍率一动不动', async () => {
    const wrapper = mountCanvas()
    const base = lastView(wrapper)

    await press(wrapper, 1)
    fire('pointermove', 140, 130)

    expect(lastView(wrapper)).toEqual({
      scale: base.scale,
      tx: base.tx + 40,
      ty: base.ty + 30,
    })
    fire('pointerup', 140, 130)
    wrapper.unmount()
  })

  /** 验证平移按相对于起手位置的累计位移计算。 */
  it('每一帧都按起手以来的累计位移算，不是逐帧再加一次', async () => {
    const wrapper = mountCanvas()
    const base = lastView(wrapper)

    await press(wrapper, 1)
    fire('pointermove', 110, 100)
    fire('pointermove', 130, 100)

    expect(lastView(wrapper).tx).toBe(base.tx + 30)
    fire('pointerup', 130, 100)
    wrapper.unmount()
  })

  /** 验证松手结束后不再响应后续全局指针移动。 */
  it('松手那一下收一次场，之后的指针移动不再改视口', async () => {
    const wrapper = mountCanvas()

    await press(wrapper, 1)
    fire('pointermove', 130, 100)
    fire('pointerup', 130, 100)
    const settled = lastView(wrapper)
    fire('pointermove', 400, 400)

    expect(lastView(wrapper)).toEqual(settled)
    wrapper.unmount()
  })

  /** 验证手型模式下左键拖动执行平移且不触发背景点击。 */
  it('手型工具下左键即平移，这一按不算点空白', async () => {
    const wrapper = mountCanvas(BOX, true)
    const base = lastView(wrapper)

    await press(wrapper, 0)
    fire('pointermove', 160, 100)

    expect(lastView(wrapper).tx).toBe(base.tx + 60)
    expect(wrapper.emitted('backgroundDown')).toBeUndefined()
    fire('pointerup', 160, 100)
    wrapper.unmount()
  })

  /** 验证手势取消时视口恢复到起手状态。 */
  it('中途取消退回起手时的视口', async () => {
    const wrapper = mountCanvas()
    const base = lastView(wrapper)

    await press(wrapper, 1)
    fire('pointermove', 300, 300)
    fire('pointercancel', 300, 300)

    expect(lastView(wrapper)).toEqual(base)
    wrapper.unmount()
  })
})

/** 验证点击画布空白区域的事件抛出规则。 */
describe('点空白', () => {
  /** 验证左键点击空白区域上抛 backgroundDown 事件。 */
  it('左键按在空白上抛给页面去清选中或起框选', async () => {
    const wrapper = mountCanvas()

    await press(wrapper, 0)

    expect(wrapper.emitted('backgroundDown')).toHaveLength(1)
  })

  /** 验证右键点击空白区域不上抛 backgroundDown 事件。 */
  it('右键不抛：那一按留给右键菜单', async () => {
    const wrapper = mountCanvas()

    await press(wrapper, 2)

    expect(wrapper.emitted('backgroundDown')).toBeUndefined()
  })
})

/** 验证插槽提供的视口换算与手势注册接口。 */
describe('交给各层的那一套', () => {
  /** 验证插槽暴露当前视口及双向坐标换算函数。 */
  it('插槽递出视口与两个方向的换算', () => {
    const seen: ApiHolder = { api: null }
    const wrapper = mount(EditorCanvas, {
      props: { canvas: CANVAS, hostSize: BOX },
      slots: {
        default: (api: CanvasApi) => {
          seen.api = api
          return h('i', { 'data-test': 'layer' })
        },
      },
    })

    const api = seen.api
    if (api === null) throw new Error('插槽没拿到画布那一套')
    expect(api.view).toEqual(lastView(wrapper))
    expect(api.toDesign({ clientX: 240, clientY: 130 })).toEqual(
      toDesignPoint(api.view, { x: 240, y: 130 }),
    )
    expect(api.toLocal({ x: 0, y: 0 })).toEqual({
      x: api.view.tx,
      y: api.view.ty,
    })
  })

  /** 验证组件卸载后坐标换算函数返回 null。 */
  it('宿主没了之后换算回 null，不是把 NaN 交给还攥着这一套的层', () => {
    const seen: ApiHolder = { api: null }
    const wrapper = mount(EditorCanvas, {
      props: { canvas: CANVAS, hostSize: BOX },
      slots: {
        default: (api: CanvasApi) => {
          seen.api = api
          return h('i')
        },
      },
    })
    const api = seen.api
    if (api === null) throw new Error('插槽没拿到画布那一套')

    wrapper.unmount()

    expect(api.toDesign({ clientX: 240, clientY: 130 })).toBeNull()
  })

  /** 验证子层注册的手势按当前视口换算落点且不修改视口。 */
  it('各层从插槽里起的手势按当前视口换算落点，且一点不碰视口', () => {
    const seen: ApiHolder = { api: null }
    const rec: Recorder = { frames: [], ends: [] }
    const wrapper = mount(EditorCanvas, {
      props: { canvas: CANVAS, hostSize: BOX },
      slots: {
        default: (api: CanvasApi) => {
          seen.api = api
          return h('i')
        },
      },
    })
    const api = seen.api
    if (api === null) throw new Error('插槽没拿到画布那一套')
    const settled = lastView(wrapper)

    api.startGesture({
      kind: 'move',
      event: new PointerEvent('pointerdown', { clientX: 200, clientY: 100 }),
      onMove: (frame) => rec.frames.push(frame),
      onEnd: (frame, end) => {
        rec.frames.push(frame)
        rec.ends.push(end)
      },
    })
    fire('pointermove', 240, 130)
    fire('pointerup', 240, 130)

    expect(rec.frames[0]?.to).toEqual(
      toDesignPoint(settled, { x: 240, y: 130 }),
    )
    expect(rec.ends).toEqual(['done'])
    expect(lastView(wrapper)).toEqual(settled)
  })
})

/** 验证组件卸载时的手势收场与监听清理行为。 */
describe('卸载', () => {
  /** 验证平移中途卸载时保留已完成位移。 */
  it('拖到一半卸载：补一次收场，拖出来的那段位移不退回去', async () => {
    const wrapper = mountCanvas()
    const base = lastView(wrapper)
    await press(wrapper, 1)
    fire('pointermove', 140, 100)

    wrapper.unmount()

    expect(lastView(wrapper).tx).toBe(base.tx + 40)
  })

  /** 验证卸载后忽略后续全局指针事件。 */
  it('卸载之后 window 上不再留下任何一副指针监听', async () => {
    const wrapper = mountCanvas()
    await press(wrapper, 1)
    fire('pointermove', 140, 100)
    wrapper.unmount()
    const settled = views(wrapper).length

    fire('pointermove', 400, 400)
    fire('pointerup', 400, 400)

    expect(views(wrapper)).toHaveLength(settled)
  })

  /** 验证卸载时断开 ResizeObserver 监听。 */
  it('卸载摘掉 ResizeObserver', () => {
    const disconnect = vi.fn()
    const observe = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe
        disconnect = disconnect
      },
    )
    const wrapper = mountCanvas(null)
    expect(observe).toHaveBeenCalledTimes(1)

    wrapper.unmount()

    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})

/** 验证从调色板拖放样式至画布的事件过滤与坐标转换。 */
describe('调色板拖放', () => {
  /** 验证已知样式拖拽进入与悬停时阻止默认行为并设置复制光标。 */
  it.each(['dragenter', 'dragover'] as const)(
    '拖着一份样式悬上来的 %s 都拦下缺省动作，光标给「复制」',
    (type) => {
      const wrapper = mountCanvas()
      const transfer = styleTransfer('steam-source')

      const event = drag(wrapper, type, transfer, { x: 300, y: 200 })

      expect(event.defaultPrevented).toBe(true)
      expect(transfer.dropEffect).toBe('copy')
    },
  )

  /** 验证未知 MIME 拖拽悬停时不做拦截。 */
  it('不认识的那些一律不拦，画布不装成收得下', () => {
    const wrapper = mountCanvas()
    const transfer = styleTransfer('steam-source', 'text/plain')

    const event = drag(wrapper, 'dragover', transfer, { x: 300, y: 200 })

    expect(event.defaultPrevented).toBe(false)
    expect(transfer.dropEffect).toBe('none')
  })

  /** 验证放下有效样式时抛出换算后的设计坐标。 */
  it('松手上抛的是设计坐标的落点，不是屏幕坐标', () => {
    const wrapper = mountCanvas()
    const at = { x: 300, y: 200 }
    const design = toDesignPoint(lastView(wrapper), at)

    drag(wrapper, 'drop', styleTransfer('steam-source'), at)

    expect(wrapper.emitted('dropStyle')).toEqual([['steam-source', design]])
    expect(design).not.toEqual(at)
  })

  /** 验证放下未知 MIME 数据时不抛出样式投放事件。 */
  it('不认识的那些松手也不抛', () => {
    const wrapper = mountCanvas()

    drag(wrapper, 'drop', styleTransfer('x', 'text/plain'), { x: 10, y: 10 })

    expect(wrapper.emitted('dropStyle')).toBeUndefined()
  })

  /** 验证样式载荷为空字符串时不抛出事件。 */
  it('载荷是空串时安安静静地不做事', () => {
    const wrapper = mountCanvas()

    drag(wrapper, 'drop', styleTransfer(''), { x: 10, y: 10 })

    expect(wrapper.emitted('dropStyle')).toBeUndefined()
  })
})
