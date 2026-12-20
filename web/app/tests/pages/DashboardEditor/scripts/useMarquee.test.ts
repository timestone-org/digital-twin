/**
 * @fileoverview 校验画布框选的相交命中、累加选择、空白点击清空及事件监听清理行为。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import { layoutFrames } from '@/features/dashboard/editorLayout'
import {
  buildPlacements,
  marqueeHits,
} from '@/pages/DashboardEditor/scripts/canvasLayers'
import {
  useMarquee,
  type CanvasMarquee,
} from '@/pages/DashboardEditor/scripts/useMarquee'

const DESIGN = { width: 1920, height: 1080 } // 测试画布设计尺寸

// 测试用模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

/** 返回测试用模块清单。 */
function getManifest(): ModuleManifest {
  return MANIFEST
}

/**
 * 构造测试用画布节点载荷。
 *
 * @param id 节点标识
 * @param x 节点横坐标
 * @param y 节点纵坐标
 */
function node(id: string, x: number, y: number): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x,
    y,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

const NODES = [node('a', 10, 20), node('b', 400, 400)] // 测试用节点集合
// 测试节点的布局位置列表
const PLACEMENTS = buildPlacements({
  nodes: NODES,
  frames: layoutFrames(NODES, getManifest).frames,
  design: DESIGN,
  getManifest,
})

/** 单次框选回调记录。 */
interface Picked {
  ids: string[]
  additive: boolean
}

/** 挂载框选组合式函数测试宿主。 */
function mountMarquee() {
  const picked: Picked[] = []
  let cleared = 0
  let marquee: CanvasMarquee | null = null
  const host = defineComponent({
    /** 初始化宿主组件并创建框选控制器。 */
    setup() {
      marquee = useMarquee({
        pointerDesign: (at) => ({ x: at.clientX, y: at.clientY }),
        hitIds: (box) => marqueeHits(PLACEMENTS, box),
        onMarquee: (ids, additive) => picked.push({ ids, additive }),
        onClear: () => {
          cleared += 1
        },
      })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return {
    wrapper,
    picked,
    cleared: () => cleared,
    marquee: marquee as unknown as CanvasMarquee,
  }
}

/**
 * 向窗口派发指定坐标的指针模拟事件。
 *
 * @param type 事件类型
 * @param clientX 视口横坐标
 * @param clientY 视口纵坐标
 */
function pointer(type: string, clientX: number, clientY: number): void {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY }))
}

/**
 * 构造起点在原点的指针按下事件。
 *
 * @param shiftKey 是否按下 Shift 键
 */
function down(shiftKey = false): PointerEvent {
  return new MouseEvent('pointerdown', {
    clientX: 0,
    clientY: 0,
    shiftKey,
  }) as PointerEvent
}

/** 框选命中与空白点击行为。 */
describe('框选命中', () => {
  /** 验证节点与框选区域相交即可被选中。 */
  it('与框相交就算命中，不必被整个套住', () => {
    const { marquee, picked, wrapper } = mountMarquee()

    marquee.start(down())
    pointer('pointermove', 15, 25)
    pointer('pointerup', 15, 25)

    expect(picked).toEqual([{ ids: ['a'], additive: false }])
    wrapper.unmount()
  })

  /** 验证未与框选区域相交的节点不会被选中。 */
  it('框不到的节点不进选中集', () => {
    const { marquee, picked, wrapper } = mountMarquee()

    marquee.start(down())
    pointer('pointermove', 300, 300)
    pointer('pointerup', 300, 300)

    expect(picked[0]?.ids).toEqual(['a'])
    wrapper.unmount()
  })

  /** 验证按住 Shift 起手时框选标记为累加模式。 */
  it('按住 Shift 起手就是累加', () => {
    const { marquee, picked, wrapper } = mountMarquee()

    marquee.start(down(true))
    pointer('pointermove', 600, 600)
    pointer('pointerup', 600, 600)

    expect(picked[0]).toEqual({ ids: ['a', 'b'], additive: true })
    wrapper.unmount()
  })

  /** 验证原地单击空白处触发清空选中而非框选。 */
  it('原地单击空白清空选中，不当成框选', () => {
    const { marquee, picked, cleared, wrapper } = mountMarquee()

    marquee.start(down())
    pointer('pointermove', 2, 2)
    pointer('pointerup', 2, 2)

    expect(picked).toEqual([])
    expect(cleared()).toBe(1)
    wrapper.unmount()
  })
})

/** 框选全局监听清理行为。 */
describe('监听的生死', () => {
  /** 验证取消指针事件时清除框选且不改变选中集。 */
  it('pointercancel 只抹掉框，不改选中集', () => {
    const { marquee, picked, cleared, wrapper } = mountMarquee()

    marquee.start(down())
    pointer('pointermove', 40, 40)
    pointer('pointercancel', 40, 40)
    pointer('pointermove', 80, 80)

    expect(marquee.box.value).toBeNull()
    expect(picked).toEqual([])
    expect(cleared()).toBe(0)
    wrapper.unmount()
  })

  /** 验证指针抬起后继续移动不再产生框选。 */
  it('松手之后再动鼠标不再画框', () => {
    const { marquee, wrapper } = mountMarquee()

    marquee.start(down())
    pointer('pointermove', 40, 40)
    pointer('pointerup', 40, 40)
    pointer('pointermove', 90, 90)

    expect(marquee.box.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证框选过程中卸载宿主会移除全局监听。 */
  it('框选中被卸载时监听一起摘掉', () => {
    const { marquee, picked, wrapper } = mountMarquee()

    marquee.start(down())
    wrapper.unmount()
    pointer('pointermove', 40, 40)
    pointer('pointerup', 40, 40)

    expect(marquee.box.value).toBeNull()
    expect(picked).toEqual([])
  })
})
