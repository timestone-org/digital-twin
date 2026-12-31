/** @fileoverview CanvasMarquee 组件的框选命中、优先级与选中提交契约测试。 */
import { normalizeCanvas } from '@dt/twin2d'
import type { Pt } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, shallowRef } from 'vue'

import CanvasMarquee from '@/pages/Twin2dEditor/components/CanvasMarquee.vue'
import type { Twin2dPickKind } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type {
  Twin2dCanvasPointer,
  Twin2dGestureSpec,
} from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type { Twin2dClientPoint } from '@/pages/Twin2dEditor/scripts/viewportOps'

const CANVAS = normalizeCanvas({ width: 800, height: 600 }) // 测试用画布配置

// 包含节点、零高连线与大辅助框的框选目标夹具
const TARGETS = [
  { kind: 'nodes', id: 'n1', box: { x: 100, y: 100, w: 80, h: 60 } },
  { kind: 'nodes', id: 'n2', box: { x: 400, y: 400, w: 80, h: 60 } },
  { kind: 'edges', id: 'e1', box: { x: 90, y: 300, w: 600, h: 0 } },
  { kind: 'marks', id: 'm1', box: { x: 120, y: 120, w: 400, h: 300 } },
] as const

/** 记录框选组件上抛事件的对象接口。 */
interface Recorder {
  picks: { kind: Twin2dPickKind; ids: readonly string[]; additive: boolean }[]
  clears: number
  dones: number
}

/** 指针手势总线测试句柄接口。 */
interface Bus {
  wrapper: ReturnType<typeof mount>
  start: (spec: Twin2dGestureSpec) => boolean
}

let rec: Recorder
let bus: Bus

/**
 * 将客户端坐标直接作为设计坐标返回。
 * @param at 客户端指针坐标
 */
function identity(at: Twin2dClientPoint): Pt {
  return { x: at.clientX, y: at.clientY }
}

/** 挂载共用指针手势总线宿主并返回句柄。 */
function mountBus(): Bus {
  const holder = shallowRef<Twin2dCanvasPointer | null>(null)
  const host = defineComponent({
    /** 初始化指针手势总线实例。 */
    setup() {
      holder.value = useCanvasPointer({ toDesign: identity })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  const pointer = holder.value
  if (pointer === null) throw new Error('指针总线没装上')
  return { wrapper, start: pointer.start }
}

beforeEach(() => {
  rec = { picks: [], clears: 0, dones: 0 }
  bus = mountBus()
})

/** 挂载框选组件并接入事件记录器。 */
function mountMarquee() {
  return mount(CanvasMarquee, {
    props: {
      canvas: CANVAS,
      targets: [...TARGETS],
      source: null,
      startGesture: bus.start,
      onPick: (
        kind: Twin2dPickKind,
        ids: readonly string[],
        additive: boolean,
      ) => {
        rec.picks.push({ kind, ids, additive })
      },
      onClear: () => {
        rec.clears += 1
      },
      onDone: () => {
        rec.dones += 1
      },
    },
  })
}

/**
 * 构造 pointerdown 测试事件。
 * @param x 横坐标
 * @param y 纵坐标
 * @param init 附加事件选项
 */
function down(x: number, y: number, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent('pointerdown', { clientX: x, clientY: y, ...init })
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param x 横坐标
 * @param y 纵坐标
 * @param init 附加事件选项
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

/**
 * 传入背景按下事件以启动框选手势。
 * @param wrapper 组件挂载包装器
 * @param at 起手坐标元组
 * @param init 附加事件选项
 */
async function begin(
  wrapper: ReturnType<typeof mountMarquee>,
  at: readonly [number, number],
  init: PointerEventInit = {},
): Promise<void> {
  await wrapper.setProps({ source: down(at[0], at[1], init) })
}

/**
 * 执行完整的框选拖动操作。
 * @param wrapper 组件挂载包装器
 * @param from 起点坐标元组
 * @param to 终点坐标元组
 * @param init 附加事件选项
 */
async function dragBox(
  wrapper: ReturnType<typeof mountMarquee>,
  from: readonly [number, number],
  to: readonly [number, number],
  init: PointerEventInit = {},
): Promise<void> {
  await begin(wrapper, from, init)
  fire('pointermove', to[0], to[1], init)
  fire('pointerup', to[0], to[1], init)
}

/** 验证框选采用包围盒相交判定规则。 */
describe('包围盒相交', () => {
  /** 验证选框与目标部分相交即判定为命中。 */
  it('框到一角就算框中，不必整条都框进去', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [500, 410], [560, 470])

    expect(rec.picks).toEqual([{ kind: 'marks', ids: ['m1'], additive: false }])
    wrapper.unmount()
  })

  /** 验证零高度的水平连线可被正常框中。 */
  it('横平竖直那条零高的连线照样框得中', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [200, 290], [260, 310])

    expect(rec.picks[0]).toMatchObject({ kind: 'edges', ids: ['e1'] })
    wrapper.unmount()
  })

  /** 验证选框内无目标时触发清空选中。 */
  it('框里一个都没有时按清选中算', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [700, 500], [760, 560])

    expect(rec.picks).toEqual([])
    expect(rec.clears).toBe(1)
    wrapper.unmount()
  })
})

/** 验证同时框中多类元素时的优先级与批量返回契约。 */
describe('一次只出一类', () => {
  /** 验证同时命中多类目标时优先返回节点。 */
  it('同时框到几类时节点最优先', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [50, 50], [200, 200])

    expect(rec.picks).toEqual([{ kind: 'nodes', ids: ['n1'], additive: false }])
    wrapper.unmount()
  })

  /** 验证仅框中标注时返回标注集合。 */
  it('没有节点也没有连线时才轮到标注', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [300, 330], [360, 380])

    expect(rec.picks).toEqual([{ kind: 'marks', ids: ['m1'], additive: false }])
    wrapper.unmount()
  })

  /** 验证同类多个目标全部包含在返回结果中。 */
  it('框到一批同类时一次全给', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [50, 50], [700, 550])

    expect(rec.picks[0]).toMatchObject({ kind: 'nodes', ids: ['n1', 'n2'] })
    wrapper.unmount()
  })
})

/** 验证框选期间延迟提交选中态与收场契约。 */
describe('松手才落选中态', () => {
  /** 验证拖动过程中不上抛中间选中结果。 */
  it('拖框的每一帧都不上抛', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [50, 50])
    for (let step = 1; step <= 20; step += 1) {
      fire('pointermove', 50 + step * 5, 50 + step * 5)
    }

    expect(rec.picks).toEqual([])
    expect(rec.clears).toBe(0)

    fire('pointerup', 200, 200)

    expect(rec.picks).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证手势结束时触发一次 done 通知。 */
  it('收场时交代一次，调用方借它把起手清空', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [50, 50], [200, 200])

    expect(rec.dones).toBe(1)
    wrapper.unmount()
  })

  /** 验证相同的起手事件不会重复启动框选。 */
  it('同一个起手事件不重复起手', async () => {
    const wrapper = mountMarquee()
    const at = down(50, 50)

    await wrapper.setProps({ source: at })
    await wrapper.setProps({ source: null })
    await wrapper.setProps({ source: at })
    fire('pointerup', 50, 50)

    expect(rec.dones).toBe(1)
    wrapper.unmount()
  })

  /** 验证单击空白区域触发清空选中。 */
  it('点一下空白就是清选中', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [50, 50])
    fire('pointerup', 50, 50)

    expect(rec.clears).toBe(1)
    expect(rec.picks).toEqual([])
    wrapper.unmount()
  })

  /** 验证加选修饰键下单击空白不清空选中。 */
  it('加选时点空白不清选中', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [50, 50], { ctrlKey: true })
    fire('pointerup', 50, 50, { ctrlKey: true })

    expect(rec.clears).toBe(0)
    wrapper.unmount()
  })

  /** 验证框选将加选标记透传给上层。 */
  it('加选原样传给上层', async () => {
    const wrapper = mountMarquee()

    await dragBox(wrapper, [50, 50], [200, 200], { metaKey: true })

    expect(rec.picks[0]).toMatchObject({ additive: true })
    wrapper.unmount()
  })

  /** 验证指针取消时放弃框选且不清选中。 */
  it('系统抢走指针时整框作废', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [50, 50])
    fire('pointermove', 200, 200)
    fire('pointercancel', 200, 200)

    expect(rec.picks).toEqual([])
    expect(rec.clears).toBe(0)
    wrapper.unmount()
  })

  /** 验证拖动中途宿主卸载时提交当前框选结果。 */
  it('拖到一半画布宿主走了，那一框照样落', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [50, 50])
    fire('pointermove', 200, 200)
    bus.wrapper.unmount()

    expect(rec.picks).toEqual([{ kind: 'nodes', ids: ['n1'], additive: false }])
    wrapper.unmount()
  })

  /** 验证未形成选框时宿主卸载不触发清空选中。 */
  it('宿主走时的空框不清选中', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [50, 50])
    bus.wrapper.unmount()

    expect(rec.clears).toBe(0)
    wrapper.unmount()
  })
})

/** 验证选框几何矩形的显示与阈值规则。 */
describe('框本身', () => {
  /** 验证反向拖动仍能渲染规范化外接矩形并在松手后隐藏。 */
  it('往左上拖也画得出，落的是两点的外接盒', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [300, 300])
    fire('pointermove', 220, 240)
    await wrapper.vm.$nextTick()
    const box = wrapper.find('[data-test="marquee-box"]')

    expect([
      box.attributes('x'),
      box.attributes('y'),
      box.attributes('width'),
      box.attributes('height'),
    ]).toEqual(['220', '240', '80', '60'])

    fire('pointerup', 220, 240)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="marquee-box"]').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证未达到起手阈值时不渲染选框矩形。 */
  it('没越过起手阈值就不画框', async () => {
    const wrapper = mountMarquee()

    await begin(wrapper, [300, 300])
    fire('pointermove', 302, 301)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="marquee-box"]').exists()).toBe(false)
    fire('pointerup', 302, 301)
    wrapper.unmount()
  })
})

/** 验证松手提交采用 pointerup 事件帧的最终选框范围。 */
it('选中按松手那一帧的框算，不是倒数第二帧', async () => {
  const wrapper = mountMarquee()

  await begin(wrapper, [700, 500])
  fire('pointermove', 760, 560)
  fire('pointerup', 500, 410)

  expect(rec.picks).toEqual([{ kind: 'marks', ids: ['m1'], additive: false }])
  expect(rec.clears).toBe(0)
  wrapper.unmount()
})
