/** @fileoverview CanvasEdgeHandles 组件的拐点与端点把手交互契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Pt, Twin2dConfig, Twin2dEdge } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, shallowRef } from 'vue'

import CanvasEdgeHandles from '@/pages/Twin2dEditor/components/CanvasEdgeHandles.vue'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import type { Twin2dSnapOptions } from '@/pages/Twin2dEditor/scripts/snapping'
import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type { Twin2dClientPoint } from '@/pages/Twin2dEditor/scripts/viewportOps'

// 含右侧引脚的测试节点样式
const NODE_STYLE = {
  id: 'ns',
  name: '方块',
  size: { w: 100, h: 60 },
  ports: [{ id: 'r', at: { kind: 'perim', t: 0.375 }, side: 'right' }],
}

// 直线路由测试连线样式
const EDGE_STYLE = {
  id: 'es',
  name: '直线',
  route: 'straight',
  cornerRadius: 0,
  strokes: [{ id: 'core', width: 2 }],
}

// 含单拐点连线的测试文档
const DOC: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 400, grid: 20 },
  styles: [NODE_STYLE],
  edgeStyles: [EDGE_STYLE],
  nodes: [
    { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
    { id: 'b', styleId: 'ns', x: 400, y: 0, w: 100, h: 60 },
    { id: 'c', styleId: 'ns', x: 0, y: 200, w: 100, h: 60 },
  ],
  edges: [
    {
      id: 'e1',
      styleId: 'es',
      from: { nodeId: 'a', t: 0.375 },
      to: { nodeId: 'b', t: 0.875 },
      waypoints: [{ x: 200, y: 100 }],
    },
  ],
})

// 测试用吸附配置
const SNAP: Twin2dSnapOptions = {
  ...TWIN_2D_DEFAULT_SNAP,
  grid: 20,
  guides: false,
}

/**
 * 将客户端坐标直接作为设计坐标返回。
 * @param at 客户端指针坐标
 */
function identity(at: Twin2dClientPoint): Pt {
  return { x: at.clientX, y: at.clientY }
}

/**
 * 读取配置中的第一条连线。
 * @param config 测试文档配置
 */
function edgeOf(config: Twin2dConfig): Twin2dEdge {
  const edge = config.edges[0]
  if (edge === undefined) throw new Error('这份文档里没有连线')
  return edge
}

/** 挂载连线把手组件的测试上下文。 */
interface Stand {
  wrapper: ReturnType<typeof mount>
  previews: (Twin2dEdge | null)[]
  changes: Twin2dEdge[]
  hide: () => Promise<void>
  setEdge: (next: Twin2dEdge) => Promise<void>
}

/** 挂载连线把手组件的可选参数。 */
interface Options {
  edge?: Twin2dEdge
  snap?: Twin2dSnapOptions
  scale?: number
}

/**
 * 挂载连线把手组件并返回测试上下文。
 * @param options 挂载覆盖选项
 */
function mountHandles(options: Options = {}): Stand {
  const shown = shallowRef(true)
  const edge = shallowRef(options.edge ?? edgeOf(DOC))
  const previews: (Twin2dEdge | null)[] = []
  const changes: Twin2dEdge[] = []
  const host = defineComponent({
    /** 初始化把手宿主组件并绑定指针手势。 */
    setup() {
      const pointer = useCanvasPointer({ toDesign: identity })
      return () =>
        shown.value
          ? h(CanvasEdgeHandles, {
              canvas: DOC.canvas,
              edge: edge.value,
              nodes: DOC.nodes,
              nodeStyles: DOC.styles,
              edgeStyles: DOC.edgeStyles,
              snap: options.snap ?? SNAP,
              scale: options.scale ?? 1,
              startGesture: pointer.start,
              cancelGesture: pointer.cancel,
              onPreview: (edge: Twin2dEdge | null) => previews.push(edge),
              onChange: (edge: Twin2dEdge) => changes.push(edge),
            })
          : h('div')
    },
  })
  const wrapper = mount(host)
  return {
    wrapper,
    previews,
    changes,
    hide: async () => {
      shown.value = false
      await nextTick()
    },
    setEdge: async (next) => {
      edge.value = next
      await nextTick()
    },
  }
}

/**
 * 在指定测试标识的把手上派发 pointerdown 事件。
 * @param stand 把手组件测试上下文
 * @param test 把手的 data-test 标识
 * @param at 按下坐标
 */
function down(stand: Stand, test: string, at: Pt): void {
  stand.wrapper.get(`[data-test="${test}"]`).element.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      clientX: at.x,
      clientY: at.y,
    }),
  )
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param at 事件坐标
 * @param init 附加事件选项
 */
function fire(type: string, at: Pt, init: PointerEventInit = {}): void {
  window.dispatchEvent(
    new PointerEvent(type, { clientX: at.x, clientY: at.y, ...init }),
  )
}

/**
 * 读取连线的首个拐点坐标。
 * @param edge 目标连线对象
 */
function bendOf(edge: Twin2dEdge): Pt | undefined {
  return edge.waypoints[0]
}

/** 验证拐点与端点把手的定位及缩放契约。 */
describe('把手摆位', () => {
  /** 验证拐点与端点把手数量及坐标对齐。 */
  it('每个拐点一枚、两端各一枚，落在真实折线的头尾上', () => {
    const { wrapper } = mountHandles()
    const bends = wrapper.findAll('[data-test="edge-bend-handle"]')
    const ends = wrapper.findAll('[data-test="edge-end-handle"]')

    expect(bends).toHaveLength(1)
    expect(bends[0]?.attributes('cx')).toBe('200')
    expect(bends[0]?.attributes('cy')).toBe('100')
    expect(ends).toHaveLength(2)
    expect(ends[0]?.attributes('data-id')).toBe('from')
  })

  /** 验证无效连线不渲染端点把手。 */
  it('连线挂不上时不画两端把手，也不摆到画布原点上', () => {
    const stand = mountHandles({
      edge: { ...edgeOf(DOC), styleId: 'gone' },
    })

    expect(stand.wrapper.findAll('[data-test="edge-end-handle"]')).toEqual([])
  })

  /** 验证把手半径按缩放倍率反比调整以保持视觉恒定。 */
  it('把手按屏幕像素恒定大小：倍率翻倍，设计半径减半', () => {
    const one = mountHandles().wrapper
    const two = mountHandles({ scale: 2 }).wrapper
    /**
     * 读取挂载实例中拐点把手的半径。
     * @param wrapper 组件挂载包装器
     */
    const radius = (wrapper: ReturnType<typeof mount>): number =>
      Number(wrapper.get('[data-test="edge-bend-handle"]').attributes('r'))

    expect(radius(two)).toBeCloseTo(radius(one) / 2)
  })
})

/** 验证拖动与双击拐点把手的变更提交契约。 */
describe('拖一个拐点', () => {
  /** 验证连续拖动仅在松手时提交一次变更。 */
  it('走几十帧只在松手那一下落一次 change', () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    for (let step = 1; step <= 30; step += 1) {
      fire('pointermove', { x: 200 + step, y: 100 + step })
    }

    expect(stand.changes).toHaveLength(0)
    expect(stand.previews.length).toBeGreaterThan(20)

    fire('pointerup', { x: 243, y: 118 })

    expect(stand.changes).toHaveLength(1)
    expect(bendOf(stand.changes[0] ?? edgeOf(DOC))).toEqual({ x: 240, y: 120 })
  })

  /** 验证右键按下不会启动拐点拖动。 */
  it('右键按在拐点把手上不起拖动', () => {
    const stand = mountHandles()
    stand.wrapper.get('[data-test="edge-bend-handle"]').element.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        clientX: 200,
        clientY: 100,
        button: 2,
      }),
    )
    fire('pointermove', { x: 260, y: 160 })
    fire('pointerup', { x: 260, y: 160 })

    expect(stand.changes).toHaveLength(0)
  })

  /** 验证最终提交采用松手时的位置坐标。 */
  it('落库的是松手那一帧的位置，不是倒数第二帧', () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 210, y: 110 })
    fire('pointerup', { x: 243, y: 118 })

    expect(bendOf(stand.changes[0] ?? edgeOf(DOC))).toEqual({ x: 240, y: 120 })
  })

  /** 验证拐点移动按相对位移计算。 */
  it('跟的是位移不是指针落点：抓在把手边上不会跳', () => {
    const stand = mountHandles({ snap: { ...SNAP, enabled: false } })
    down(stand, 'edge-bend-handle', { x: 204, y: 104 })
    fire('pointermove', { x: 214, y: 114 })
    fire('pointerup', { x: 214, y: 114 })

    expect(bendOf(stand.changes[0] ?? edgeOf(DOC))).toEqual({ x: 210, y: 110 })
  })

  /** 验证按住 Alt 键时禁用网格吸附。 */
  it('按住 Alt 的那一帧一点都不吸', () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 243, y: 118 }, { altKey: true })
    fire('pointerup', { x: 243, y: 118 }, { altKey: true })

    expect(bendOf(stand.changes[0] ?? edgeOf(DOC))).toEqual({ x: 243, y: 118 })
  })

  /** 验证未越过移动阈值时不产生预览或提交。 */
  it('没挪过的那一按不落 commit，也不写草稿', () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 202, y: 100 })
    fire('pointerup', { x: 202, y: 100 })

    expect(stand.changes).toEqual([])
    expect(stand.previews).toEqual([])
  })

  /** 验证指针被取消时放弃本次修改并清空预览。 */
  it('被系统抢走指针时整手撤掉，草稿跟着归零', () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 240, y: 120 })
    fire('pointercancel', { x: 240, y: 120 })

    expect(stand.changes).toEqual([])
    expect(stand.previews.at(-1)).toBeNull()
  })

  /** 验证双击拐点把手时删除该拐点。 */
  it('双击一枚拐点把手就删掉它', async () => {
    const stand = mountHandles()
    await stand.wrapper
      .get('[data-test="edge-bend-handle"]')
      .trigger('dblclick')

    expect(stand.changes).toHaveLength(1)
    expect(stand.changes[0]?.waypoints).toEqual([])
  })
})

/** 验证拖动连线端点把手的吸附与提交契约。 */
describe('拖一端', () => {
  /** 验证端点拖至其他节点时吸附到对应引脚。 */
  it('落到别的节点上就吸到它的引脚', () => {
    const stand = mountHandles()
    down(stand, 'edge-end-handle', { x: 100, y: 30 })
    fire('pointermove', { x: 96, y: 232 })
    fire('pointerup', { x: 96, y: 232 })

    expect(stand.changes[0]?.from).toEqual({
      nodeId: 'c',
      portId: 'r',
      t: null,
    })
  })

  /** 验证端点落在节点非引脚区域时记录周长参数。 */
  it('落在节点身上但够不着引脚时钉周长参数', () => {
    const stand = mountHandles()
    down(stand, 'edge-end-handle', { x: 100, y: 30 })
    fire('pointermove', { x: 50, y: 205 })
    fire('pointerup', { x: 50, y: 205 })

    expect(stand.changes[0]?.from).toEqual({
      nodeId: 'c',
      portId: '',
      t: 0.125,
    })
  })

  /** 验证拖动末端把手仅更新末端且保持起点不变。 */
  it('拖的是末端就只改末端，另一端原样', () => {
    const stand = mountHandles()
    const ends = stand.wrapper.findAll('[data-test="edge-end-handle"]')
    ends[1]?.element.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        clientX: 400,
        clientY: 30,
      }),
    )
    fire('pointermove', { x: 96, y: 232 })
    fire('pointerup', { x: 96, y: 232 })

    expect(stand.changes[0]?.to).toEqual({
      nodeId: 'c',
      portId: 'r',
      t: null,
    })
    expect(stand.changes[0]?.from).toEqual(edgeOf(DOC).from)
  })

  /** 验证端点松手在空白处时保持原状且不提交。 */
  it('松手落在空白处则这一端不动，一次 commit 都不落', () => {
    const stand = mountHandles()
    down(stand, 'edge-end-handle', { x: 100, y: 30 })
    fire('pointermove', { x: 600, y: 300 })
    fire('pointerup', { x: 600, y: 300 })

    expect(stand.changes).toEqual([])
  })
})

/** 验证手势中途外部连线更新时放弃旧草稿。 */
describe('手势中途文档换了一份', () => {
  /** 验证文档变更后松手不再提交基于旧文档的草稿。 */
  it('松手时不再交按旧文档算出来的草稿，草稿也撤掉', async () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 240, y: 120 })
    await stand.setEdge({ ...edgeOf(DOC), waypoints: [{ x: 300, y: 200 }] })
    fire('pointerup', { x: 260, y: 140 })

    expect(stand.changes).toEqual([])
    expect(stand.previews.at(-1)).toBeNull()
  })
})

/** 验证拖动中途或空闲卸载时的提交与清理行为。 */
describe('拖到一半被卸载', () => {
  /** 验证拖动中途卸载时补交一次最终变更。 */
  it('补上这一次 change，改动不至于既没进撤销栈也没落库', async () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 243, y: 118 })
    await stand.hide()

    expect(stand.changes).toHaveLength(1)
    expect(bendOf(stand.changes[0] ?? edgeOf(DOC))).toEqual({ x: 240, y: 120 })
  })

  /** 验证卸载后不再响应后续全局指针事件。 */
  it('卸载之后 window 上再动指针，一次 change 都不再落', async () => {
    const stand = mountHandles()
    down(stand, 'edge-bend-handle', { x: 200, y: 100 })
    fire('pointermove', { x: 243, y: 118 })
    await stand.hide()
    fire('pointermove', { x: 300, y: 300 })
    fire('pointerup', { x: 300, y: 300 })

    expect(stand.changes).toHaveLength(1)
  })

  /** 验证未拖动状态下卸载不产生任何变更或预览。 */
  it('没在拖的时候卸载不落任何一次 change', async () => {
    const stand = mountHandles()
    await stand.hide()

    expect(stand.changes).toEqual([])
    expect(stand.previews).toEqual([])
  })
})
