/**
 * @fileoverview 验证画布拖动的位移吸附、参考线对齐、8 向与钉位缩放、
 * 多选批量移动、容器换父换算以及拖动会话的结束与卸载清理契约。
 */
import type { NodeBox } from '@dt/runtime'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import {
  normalizeEditorGrid,
  normalizeSnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { NodeGeometry } from '@/features/dashboard/editorDoc'
import {
  computeDrag,
  reparentGeometry,
  type CanvasDrag,
  type DragItem,
  type DragSession,
  type DropTarget,
} from '@/pages/DashboardEditor/scripts/canvasDrag'
import { useCanvasDrag } from '@/pages/DashboardEditor/scripts/useCanvasDrag'

// 默认画布层尺寸
const LAYER = { width: 1000, height: 800 }
// 步进为 10 像素的测试吸附配置
const SNAP = normalizeSnapConfig({ mode: 'px', step: 10 })
// 默认编辑器网格配置
const GRID = normalizeEditorGrid()
// 默认起始节点矩形
const START: NodeBox = { x: 100, y: 100, w: 200, h: 100 }

/**
 * 构造拖动项描述对象。
 * @param nodeId 节点标识
 * @param start 起始矩形
 * @param over 需要覆盖的字段
 */
function item(
  nodeId: string,
  start: NodeBox,
  over: Partial<DragItem> = {},
): DragItem {
  return {
    nodeId,
    parentId: null,
    start,
    originX: 0,
    originY: 0,
    layer: LAYER,
    minW: 24,
    minH: 24,
    pinnedEdge: null,
    ...over,
  }
}

/**
 * 构造拖动会话上下文。
 * @param over 需要覆盖的会话字段及锚点项
 */
function session(
  over: Partial<DragSession> & { anchor: DragItem },
): DragSession {
  return {
    kind: 'move',
    dir: { x: 0, y: 0 },
    clientX: 0,
    clientY: 0,
    items: [over.anchor],
    excluded: new Set([over.anchor.nodeId]),
    candidates: [],
    snap: SNAP,
    grid: GRID,
    wasMulti: false,
    moved: false,
    ...over,
  }
}

// 默认单帧吸附与参考线阈值参数
const FRAME = { free: false, threshold: 6 }

/** 验证节点位移时的吸附、边界裁剪与多选联动。 */
describe('位移', () => {
  /** 验证位移结果按步进配置吸附。 */
  it('位移后按步进吸附', () => {
    const current = session({ anchor: item('a', START) })

    const result = computeDrag(current, { dx: 13, dy: -7, ...FRAME })

    expect(result.rects.get('a')).toEqual({ x: 110, y: 90, w: 200, h: 100 })
  })

  /** 验证自由模式下跳过吸附并保持原始像素位移。 */
  it('按住 Alt 是自由像素放置，一点都不吸', () => {
    const current = session({ anchor: item('a', START) })

    const result = computeDrag(current, {
      dx: 13,
      dy: -7,
      ...FRAME,
      free: true,
    })

    expect(result.rects.get('a')).toEqual({ x: 113, y: 93, w: 200, h: 100 })
  })

  /** 验证参考线命中时优先吸附参考线并输出引导线。 */
  it('参考线命中的那一轴优先吸边线，压过步进', () => {
    const current = session({
      anchor: item('a', START),
      candidates: [{ left: 118, top: 0, width: 50, height: 50 }],
    })

    const result = computeDrag(current, { dx: 13, dy: 0, ...FRAME })

    expect(result.rects.get('a')?.x).toBe(118)
    expect(result.guides).toContainEqual(
      expect.objectContaining({ orientation: 'v', pos: 118 }),
    )
  })

  /** 验证超出画布边界的节点被限制在本层范围内。 */
  it('拖出画布的部分夹回本层边界', () => {
    const current = session({ anchor: item('a', START) })

    const result = computeDrag(current, { dx: 9000, dy: 9000, ...FRAME })

    expect(result.rects.get('a')).toEqual({ x: 800, y: 700, w: 200, h: 100 })
  })

  /** 验证多选位移将锚点净位移同步应用到全部选中项。 */
  it('多选整体位移：锚点吸附后的净位移原样施加到其余项', () => {
    const anchor = item('a', START)
    const other = item('b', { x: 400, y: 300, w: 50, h: 50 })
    const current = session({ anchor, items: [anchor, other] })

    const result = computeDrag(current, { dx: 13, dy: 13, ...FRAME })

    expect(result.rects.get('a')).toEqual({ x: 110, y: 110, w: 200, h: 100 })
    expect(result.rects.get('b')).toEqual({ x: 410, y: 310, w: 50, h: 50 })
  })
})

/** 验证节点各方向缩放、最小尺寸限制与钉位约束。 */
describe('缩放', () => {
  /** 验证拖动右下角只改变宽度与高度。 */
  it('拖右下角只动宽高', () => {
    const current = session({
      anchor: item('a', START),
      kind: 'resize',
      dir: { x: 1, y: 1 },
    })

    const result = computeDrag(current, { dx: 13, dy: 13, ...FRAME })

    expect(result.rects.get('a')).toEqual({ x: 100, y: 100, w: 210, h: 110 })
  })

  /** 验证拖动左上角同时改变坐标与尺寸。 */
  it('拖左上角同时动起点与宽高', () => {
    const current = session({
      anchor: item('a', START),
      kind: 'resize',
      dir: { x: -1, y: -1 },
    })

    const result = computeDrag(current, { dx: -13, dy: -13, ...FRAME })

    expect(result.rects.get('a')).toEqual({ x: 90, y: 90, w: 210, h: 110 })
  })

  /** 验证缩放时仅吸附正在拖拽的边。 */
  it('只吸正在动的那条边：拖右边时左边不会被参考线拽走', () => {
    const current = session({
      anchor: item('a', START),
      kind: 'resize',
      dir: { x: 1, y: 0 },
      candidates: [{ left: 104, top: 0, width: 2, height: 2 }],
    })

    const result = computeDrag(current, { dx: 13, dy: 0, ...FRAME })

    expect(result.rects.get('a')?.x).toBe(100)
  })

  /** 验证节点缩放不小于最小宽高限制。 */
  it('缩不到比最小边长还小', () => {
    const current = session({
      anchor: item('a', START),
      kind: 'resize',
      dir: { x: 1, y: 1 },
    })

    const result = computeDrag(current, { dx: -9000, dy: -9000, ...FRAME })

    expect(result.rects.get('a')).toMatchObject({ w: 24, h: 24 })
  })

  /** 验证钉顶节点拖动下沿时仅调整高度且上沿固定。 */
  it('钉顶的横向被钉死、上沿不动，拖下沿只改高', () => {
    const current = session({
      anchor: item('h', { x: 0, y: 0, w: 1000, h: 80 }, { pinnedEdge: 'top' }),
      kind: 'resize',
      dir: { x: 0, y: 1 },
    })

    const result = computeDrag(current, { dx: 50, dy: 23, ...FRAME })

    expect(result.rects.get('h')).toEqual({ x: 0, y: 0, w: 1000, h: 100 })
  })

  /** 验证钉底节点拖动上沿时保持下沿贴合本层底边。 */
  it('钉底的拖上沿：高变大、下沿仍贴着本层底边', () => {
    const current = session({
      anchor: item(
        'f',
        { x: 0, y: 720, w: 1000, h: 80 },
        { pinnedEdge: 'bottom' },
      ),
      kind: 'resize',
      dir: { x: 0, y: -1 },
    })

    const result = computeDrag(current, { dx: 50, dy: -23, ...FRAME })

    expect(result.rects.get('f')).toEqual({ x: 0, y: 700, w: 1000, h: 100 })
  })

  /** 验证未贴底的钉底节点调整时重新贴合底边。 */
  it('钉底的节点没贴底时，一动就被重新贴回底边', () => {
    const current = session({
      anchor: item(
        'f',
        { x: 0, y: 300, w: 1000, h: 80 },
        { pinnedEdge: 'bottom' },
      ),
      kind: 'resize',
      dir: { x: 0, y: -1 },
    })

    const result = computeDrag(current, { dx: 0, dy: -20, ...FRAME })

    expect(result.rects.get('f')).toEqual({ x: 0, y: 700, w: 1000, h: 100 })
  })
})

/** 验证换父时的局部坐标换算。 */
describe('换父', () => {
  /** 验证绝对坐标换算为目标容器局部坐标并执行吸附。 */
  it('绝对位置换算成目标层的局部坐标再吸附', () => {
    const target: DropTarget = {
      parentId: 'box',
      originX: 150,
      originY: 50,
      layer: { width: 400, height: 300 },
    }

    const geometry = reparentGeometry({
      anchor: item('a', START),
      rect: { x: 203, y: 104, w: 80, h: 40 },
      target,
      snap: SNAP,
      grid: GRID,
      free: false,
    })

    expect(geometry).toEqual({ x: 50, y: 50, w: 80, h: 40 })
  })
})

/** 单次节点几何变更记录。 */
interface Change {
  nodeId: string
  geometry: NodeGeometry
  isContinuous: boolean
}

/**
 * 挂载使用拖动组合式函数的宿主组件。
 * @param target 模拟的换父落点目标
 * @param scale 当前画布缩放倍率
 */
function mountDrag(target: DropTarget | null = null, scale = 1) {
  const changes: Change[] = []
  const batches: Array<[Map<string, NodeGeometry>, boolean]> = []
  const reparented: Array<[string, string | null, NodeGeometry]> = []
  const collapsed: string[] = []
  let drag: CanvasDrag | null = null
  const host = defineComponent({
    /** 注册拖动控制器与记录回调。 */
    setup() {
      drag = useCanvasDrag({
        scale: () => scale,
        dropTargetAt: () => target,
        onChange: (nodeId, geometry, isContinuous) =>
          changes.push({ nodeId, geometry, isContinuous }),
        onChangeBatch: (map, isContinuous) => batches.push([map, isContinuous]),
        onReparent: (nodeId, parentId, geometry) =>
          reparented.push([nodeId, parentId, geometry]),
        onCollapse: (nodeId) => collapsed.push(nodeId),
      })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return {
    wrapper,
    changes,
    batches,
    reparented,
    collapsed,
    drag: drag as unknown as CanvasDrag,
  }
}

/**
 * 向窗口派发指针模拟事件。
 * @param type 事件类型
 * @param clientX 视口横坐标
 * @param clientY 视口纵坐标
 */
function pointer(type: string, clientX: number, clientY: number): void {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY }))
}

/** 验证拖动会话的帧上报、缩放折算、取消、重入与卸载清理。 */
describe('一次拖动会话', () => {
  /** 验证单选拖动逐帧上报并在松手时收尾。 */
  it('单选拖动逐帧抛出，松手那一下抛一次收尾', () => {
    const { drag, changes, wrapper } = mountDrag()

    drag.start(session({ anchor: item('a', START) }))
    pointer('pointermove', 20, 0)
    pointer('pointerup', 20, 0)

    expect(changes.map((change) => change.isContinuous)).toEqual([true, false])
    expect(changes[1]?.geometry).toEqual({ x: 120, y: 100, w: 200, h: 100 })
    wrapper.unmount()
  })

  /** 验证指针位移按画布缩放倍率换算。 */
  it('屏幕位移按生效倍率折算，缩得越小不该拖得越快', () => {
    const { drag, changes, wrapper } = mountDrag(null, 0.5)

    drag.start(session({ anchor: item('a', START) }))
    pointer('pointerup', 10, 0)

    expect(changes[0]?.geometry.x).toBe(120)
    wrapper.unmount()
  })

  /** 验证倍率为零时回退按一比一折算。 */
  it('倍率为 0 时按 1 折算，不把 Infinity 写进坐标', () => {
    const { drag, changes, wrapper } = mountDrag(null, 0)

    drag.start(session({ anchor: item('a', START) }))
    pointer('pointerup', 12, 0)

    expect(changes[0]?.geometry.x).toBe(110)
    wrapper.unmount()
  })

  /** 验证多选拖动以批量事件按帧上报。 */
  it('多选拖动走批量事件，一帧一批', () => {
    const anchor = item('a', START)
    const other = item('b', { x: 400, y: 300, w: 50, h: 50 })
    const { drag, batches, changes, wrapper } = mountDrag()

    drag.start(session({ anchor, items: [anchor, other], wasMulti: true }))
    pointer('pointermove', 20, 0)
    pointer('pointerup', 20, 0)

    expect(batches.map(([, live]) => live)).toEqual([true, false])
    expect(batches[1]?.[0].get('b')).toEqual({ x: 420, y: 300, w: 50, h: 50 })
    expect(changes).toEqual([])
    wrapper.unmount()
  })

  /** 验证多选下原地单击收敛为单选且不产生几何变更。 */
  it('多选里原地单击收敛成单选，且不记一笔几何变更', () => {
    const anchor = item('a', START)
    const { drag, batches, collapsed, wrapper } = mountDrag()

    drag.start(session({ anchor, items: [anchor], wasMulti: true }))
    pointer('pointerup', 0, 0)

    expect(collapsed).toEqual(['a'])
    expect(batches).toEqual([])
    wrapper.unmount()
  })

  /** 验证松手落在容器内时触发换父而非普通几何提交。 */
  it('松手落进另一个容器时抛换父而不是改几何', () => {
    const { drag, changes, reparented, wrapper } = mountDrag({
      parentId: 'box',
      originX: 100,
      originY: 100,
      layer: { width: 400, height: 300 },
    })

    drag.start(session({ anchor: item('a', START) }))
    pointer('pointermove', 20, 0)
    pointer('pointerup', 20, 0)

    expect(reparented[0]).toEqual(['a', 'box', { x: 20, y: 0, w: 200, h: 100 }])
    expect(changes.filter((change) => !change.isContinuous)).toEqual([])
    wrapper.unmount()
  })

  /** 验证指针取消事件会结束会话且不触发换父。 */
  it('pointercancel 也收尾，且不换父', () => {
    const { drag, changes, reparented, wrapper } = mountDrag({
      parentId: 'box',
      originX: 100,
      originY: 100,
      layer: { width: 400, height: 300 },
    })

    drag.start(session({ anchor: item('a', START) }))
    pointer('pointermove', 20, 0)
    pointer('pointercancel', 20, 0)
    pointer('pointermove', 90, 90)

    expect(changes.at(-1)?.isContinuous).toBe(false)
    expect(reparented).toEqual([])
    expect(changes).toHaveLength(2)
    wrapper.unmount()
  })

  /** 验证拖动期间卸载组件会移除全局监听。 */
  it('拖动中被卸载时监听一起摘掉', () => {
    const { drag, changes, wrapper } = mountDrag()

    drag.start(session({ anchor: item('a', START) }))
    wrapper.unmount()
    pointer('pointermove', 99, 99)
    pointer('pointerup', 99, 99)

    expect(changes).toEqual([])
  })

  /** 验证重复发起拖动会先清理上一次会话的监听。 */
  it('再起一次拖动会先摘掉上一次的监听', () => {
    const { drag, changes, wrapper } = mountDrag()

    drag.start(session({ anchor: item('a', START) }))
    drag.start(session({ anchor: item('b', START) }))
    pointer('pointermove', 20, 0)

    expect(changes.map((change) => change.nodeId)).toEqual(['b'])
    wrapper.unmount()
  })
})
