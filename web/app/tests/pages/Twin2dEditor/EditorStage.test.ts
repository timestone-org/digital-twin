/** @fileoverview EditorStage 组件的画布层序装配、手势撤销与拖放落点契约测试。 */
import {
  Twin2dIconSprite,
  Twin2dStage,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'

import EditorStage from '@/pages/Twin2dEditor/components/EditorStage.vue'
import { TWIN_2D_EDGE_ID_PREFIX } from '@/pages/Twin2dEditor/scripts/edgeOps'
import { createTwin2dSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import type { Twin2dEditorSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { TWIN_2D_STYLE_DRAG_MIME } from '@/pages/Twin2dEditor/scripts/paletteDrag'
import { createTwin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import type { Twin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'

// 含左右双端口的测试节点样式
const STYLE = {
  id: 's1',
  name: '方块',
  size: { w: 40, h: 20 },
  ports: [
    { id: 'a', name: 'A', at: { kind: 'xy', x: 0, y: 0.5 }, side: 'left' },
    { id: 'b', name: 'B', at: { kind: 'xy', x: 1, y: 0.5 }, side: 'right' },
  ],
}

// 含节点、双连线与上下层标注的基础测试文档
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20, showGrid: true },
  styles: [STYLE],
  nodes: [
    { id: 'n1', styleId: 's1', x: 100, y: 100, w: 40, h: 20 },
    { id: 'n2', styleId: 's1', x: 300, y: 100, w: 40, h: 20 },
  ],
  edges: [
    {
      id: 'e1',
      styleId: 'waste-heat',
      from: { nodeId: 'n1', portId: 'b' },
      to: { nodeId: 'n2', portId: 'a' },
    },
    {
      id: 'e2',
      styleId: 'steam',
      from: { nodeId: 'n2', portId: 'b' },
      to: { nodeId: 'n1', portId: 'a' },
    },
  ],
  marks: [
    { id: 'm1', kind: 'rect', x: 40, y: 400, w: 60, h: 40, zOrder: 'below' },
    { id: 'm2', kind: 'rect', x: 240, y: 400, w: 60, h: 40, zOrder: 'above' },
  ],
})

const STAMP_AHEAD_MS = 1000 // 事件时间戳前移毫秒数

/** 舞台测试挂载句柄接口。 */
interface Harness {
  wrapper: VueWrapper
  doc: Twin2dDoc
  selection: Twin2dEditorSelection
  changes: () => number
}

/**
 * 挂载画布装配层并绑定真实文档与选中态。
 * @param config 初始文档配置
 */
function mountStage(config: Twin2dConfig = CONFIG): Harness {
  const doc = createTwin2dDoc({ config, bindings: [] })
  const selection = createTwin2dSelection()
  let seen = 0
  const host = defineComponent({
    /** 初始化舞台宿主组件并处理文档变更。 */
    setup() {
      return () =>
        h(EditorStage, {
          config: doc.config.value,
          selection,
          onChange: (next: Twin2dConfig) => {
            seen += 1
            doc.commit(next)
          },
        })
    },
  })
  const wrapper: VueWrapper = mount(host)
  return { wrapper, doc, selection, changes: () => seen }
}

// 编辑态与运行态图层标识映射表
const LAYER_ROLES: Readonly<Record<string, string>> = {
  'mark-layer:below': '下层标注',
  'edge-layer': '连线',
  'node-layer': '节点',
  'mark-layer:above': '上层标注',
  'marks-below': '下层标注',
  edges: '连线',
  nodes: '节点',
  'marks-above': '上层标注',
}

/**
 * 提取编辑画布中参与比对的图层语义序列。
 * @param wrapper 组件挂载包装器
 */
function editorRoles(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('[data-test="canvas-stage"] > *')
    .map((item) => {
      const layer = item.attributes('data-layer')
      const test = item.attributes('data-test') ?? ''
      return layer === undefined ? test : `${test}:${layer}`
    })
    .flatMap((key) => (key in LAYER_ROLES ? [LAYER_ROLES[key] ?? ''] : []))
}

/** 运行态舞台那一串。 */
function runtimeRoles(): string[] {
  const stage = mount(Twin2dStage, {
    props: {
      canvas: CONFIG.canvas,
      nodes: CONFIG.nodes,
      edges: CONFIG.edges,
      marks: CONFIG.marks,
      nodeStyles: CONFIG.styles,
      edgeStyles: CONFIG.edgeStyles,
      containerSize: { w: 800, h: 600 },
    },
  })
  const root: Element = stage.element
  const roles = [...root.querySelectorAll('[data-layer]')].flatMap((el) => {
    const key = el.getAttribute('data-layer') ?? ''
    return key in LAYER_ROLES ? [LAYER_ROLES[key] ?? ''] : []
  })
  stage.unmount()
  return roles
}

/**
 * 获取画布舞台子元素的测试标识顺序。
 * @param wrapper 组件挂载包装器
 */
function layerOrder(wrapper: VueWrapper): (string | undefined)[] {
  return wrapper
    .findAll('[data-test="canvas-stage"] > *')
    .map((item) => item.attributes('data-test'))
}

/**
 * 获取指定节点的 DOM 元素。
 * @param wrapper 组件挂载包装器
 * @param id 节点标识
 */
function nodeAt(wrapper: VueWrapper, id: string): Element {
  return wrapper.get(`[data-test="node"][data-id="${id}"]`).element
}

/**
 * 获取指定节点端口的 DOM 元素。
 * @param wrapper 组件挂载包装器
 * @param nodeId 节点标识
 * @param portId 端口标识
 */
function portAt(wrapper: VueWrapper, nodeId: string, portId: string): Element {
  return wrapper.get(
    `[data-test="node-port"][data-node="${nodeId}"][data-id="${portId}"]`,
  ).element
}

/**
 * 构造带有前置时间戳的 pointerdown 事件。
 * @param x 屏幕横坐标
 * @param y 屏幕纵坐标
 * @param init 附加事件选项
 */
function pointerDown(
  x: number,
  y: number,
  init: PointerEventInit,
): PointerEvent {
  const event = new PointerEvent('pointerdown', {
    clientX: x,
    clientY: y,
    button: 0,
    bubbles: true,
    ...init,
  })
  return Object.assign(event, { _vts: Date.now() + STAMP_AHEAD_MS })
}

/**
 * 在目标元素上派发 pointerdown 事件并等待更新。
 * @param el 目标 DOM 元素
 * @param x 屏幕横坐标
 * @param y 屏幕纵坐标
 * @param init 附加事件选项
 */
async function press(
  el: Element,
  x: number,
  y: number,
  init: PointerEventInit = {},
): Promise<void> {
  el.dispatchEvent(pointerDown(x, y, init))
  await nextTick()
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param x 横坐标
 * @param y 纵坐标
 * @param init 附加事件选项
 */
function fire(
  type: 'pointermove' | 'pointerup',
  x: number,
  y: number,
  init: PointerEventInit = {},
): void {
  window.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, ...init }),
  )
}

/**
 * 获取指定测试标识与实体 ID 对应的命中面元素。
 * @param wrapper 组件挂载包装器
 * @param test 命中面的 data-test 标识
 * @param id 实体标识
 */
function hitAt(wrapper: VueWrapper, test: string, id: string): Element {
  return wrapper.get(`[data-test="${test}"][data-id="${id}"]`).element
}

/**
 * 获取当前选中连线的末端把手元素。
 * @param wrapper 组件挂载包装器
 */
function endHandle(wrapper: VueWrapper): Element {
  return wrapper.get('[data-test="edge-end-handle"][data-id="to"]').element
}

/**
 * 分步执行拖动并松手等待渲染更新。
 * @param el 目标 DOM 元素
 * @param from 起点坐标
 * @param to 终点坐标
 * @param steps 移动帧数
 */
async function dragBy(
  el: Element,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps: number,
): Promise<void> {
  await press(el, from.x, from.y)
  for (let step = 1; step <= steps; step += 1) {
    const k = step / steps
    fire(
      'pointermove',
      from.x + (to.x - from.x) * k,
      from.y + (to.y - from.y) * k,
    )
  }
  fire('pointerup', to.x, to.y)
  await nextTick()
}

/**
 * 模拟从调色板拖放样式到画布指定坐标。
 * @param wrapper 组件挂载包装器
 * @param styleId 拖放的样式标识
 * @param at 放下坐标
 */
function drop(
  wrapper: VueWrapper,
  styleId: string,
  at: { x: number; y: number },
): void {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      types: [TWIN_2D_STYLE_DRAG_MIME],
      dropEffect: 'none',
      getData: (key: string) =>
        key === TWIN_2D_STYLE_DRAG_MIME ? styleId : '',
    },
  })
  Object.defineProperty(event, 'clientX', { value: at.x })
  Object.defineProperty(event, 'clientY', { value: at.y })
  const host: Element = wrapper.get('[data-test="canvas-host"]').element
  host.dispatchEvent(event)
}

/**
 * 读取指定连线的路径数据。
 * @param wrapper 组件挂载包装器
 * @param id 连线标识
 */
function edgePath(wrapper: VueWrapper, id: string): string {
  return (
    wrapper.get(`[data-test="edge-hit"][data-id="${id}"]`).attributes('d') ?? ''
  )
}

/**
 * 读取文档中指定标注的横坐标。
 * @param doc 文档状态对象
 * @param id 标注标识
 */
function markX(doc: Twin2dDoc, id: string): number {
  return doc.config.value.marks.find((mark) => mark.id === id)?.x ?? Number.NaN
}

/**
 * 读取文档中指定节点的横坐标。
 * @param doc 文档状态对象
 * @param id 节点标识
 */
function xOf(doc: Twin2dDoc, id: string): number {
  return doc.config.value.nodes.find((node) => node.id === id)?.x ?? Number.NaN
}

/** 验证画布装配层的图层渲染顺序契约。 */
describe('层序', () => {
  /** 验证各业务图层与框选层按预期顺序渲染。 */
  it('底下的标注、连线、节点、上面的标注按这个次序排', () => {
    const { wrapper } = mountStage()

    expect(layerOrder(wrapper)).toEqual([
      'mark-layer',
      'edge-layer',
      'node-layer',
      'mark-layer',
      'marquee',
    ])
  })

  /** 验证上下两层标注分别对应 below 与 above 档位。 */
  it('两层标注各画各那一档', () => {
    const { wrapper } = mountStage()

    const layers = wrapper
      .findAll('[data-test="mark-layer"]')
      .map((item) => item.attributes('data-layer'))

    expect(layers).toEqual(['below', 'above'])
  })

  /** 验证编辑画布图层顺序与运行态舞台一致。 */
  it('四层的先后与运行态舞台逐项相同', () => {
    const { wrapper } = mountStage()

    expect(editorRoles(wrapper)).toEqual(runtimeRoles())
  })

  /** 验证选中连线时把手层位于标注层之上。 */
  it('选中一条连线时把手压在两层标注之上', async () => {
    const { wrapper, selection } = mountStage()

    selection.select('edges', 'e1')
    await nextTick()

    expect(layerOrder(wrapper)).toEqual([
      'mark-layer',
      'edge-layer',
      'node-layer',
      'mark-layer',
      'edge-handles',
      'marquee',
    ])
  })
})

/** 验证舞台装配层仅挂载一次图标精灵宿主。 */
describe('sprite 宿主', () => {
  /** 验证画布内图标精灵宿主实例唯一。 */
  it('画布里挂了一次，且只挂一次', () => {
    const { wrapper } = mountStage()

    expect(wrapper.findAllComponents(Twin2dIconSprite)).toHaveLength(1)
  })
})

/** 验证一次完整手势仅产生一步撤销记录。 */
describe('一手势一步撤销', () => {
  /** 验证多帧拖动节点仅上抛一次配置变更。 */
  it('拖一个节点走了很多帧，也只上抛一次整份配置', async () => {
    const { wrapper, doc, changes } = mountStage()

    await dragBy(
      nodeAt(wrapper, 'n1'),
      { x: 110, y: 110 },
      { x: 170, y: 110 },
      6,
    )

    expect(changes()).toBe(1)
    expect(xOf(doc, 'n1')).toBe(160)
  })

  /** 验证单次撤销可恢复拖动前的节点位置。 */
  it('撤销一次就回到起手之前，撤销栈上不留第二格', async () => {
    const { wrapper, doc } = mountStage()
    await dragBy(
      nodeAt(wrapper, 'n1'),
      { x: 110, y: 110 },
      { x: 170, y: 110 },
      6,
    )

    doc.undo()

    expect(xOf(doc, 'n1')).toBe(100)
    expect(doc.canUndo.value).toBe(false)
  })

  /** 验证拖动中途卸载时补交一次配置变更。 */
  it('拖到一半被卸载，这一手照样落一次', async () => {
    const { wrapper, doc, changes } = mountStage()
    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointermove', 170, 110)

    wrapper.unmount()

    expect(changes()).toBe(1)
    expect(xOf(doc, 'n1')).toBe(160)
  })

  /** 验证点击未拖动不新增撤销记录。 */
  it('点一下没挪动，撤销栈上一格都不留', async () => {
    const { wrapper, doc, changes } = mountStage()

    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointerup', 110, 110)
    await nextTick()

    expect(changes()).toBe(0)
    expect(doc.canUndo.value).toBe(false)
  })
})

/** 验证节点点选、加选、框选与清选行为。 */
describe('选中', () => {
  /** 验证按下节点时选中该节点。 */
  it('按在一个节点上就选中它', async () => {
    const { wrapper, selection } = mountStage()

    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointerup', 110, 110)

    expect(selection.idsOf('nodes')).toEqual(['n1'])
  })

  /** 验证按住 Meta 键点击节点执行加选。 */
  it('按住 ⌘ 再点一个是加选', async () => {
    const { wrapper, selection } = mountStage()
    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointerup', 110, 110)

    await press(nodeAt(wrapper, 'n2'), 310, 110, { metaKey: true })
    fire('pointerup', 310, 110, { metaKey: true })

    expect(selection.idsOf('nodes')).toEqual(['n1', 'n2'])
  })

  /** 验证空白处框选同时选中多个节点。 */
  it('在空白处拖一个框，框住的那批一起选中', async () => {
    const { wrapper, selection } = mountStage()

    await press(wrapper.get('[data-test="canvas-host"]').element, 60, 60)
    fire('pointermove', 400, 200)
    fire('pointerup', 400, 200)
    await nextTick()

    expect(selection.idsOf('nodes')).toEqual(['n1', 'n2'])
  })

  /** 验证缺少样式定义的节点不被框选命中。 */
  it('样式悬空的节点框不中', async () => {
    const { wrapper, selection } = mountStage(
      normalizeTwin2dConfig({
        canvas: { width: 800, height: 600, grid: 20 },
        styles: [STYLE],
        nodes: [
          { id: 'n1', styleId: 's1', x: 100, y: 100, w: 40, h: 20 },
          { id: 'n9', styleId: 'nope', x: 300, y: 300, w: 40, h: 20 },
        ],
      }),
    )

    await press(wrapper.get('[data-test="canvas-host"]').element, 60, 60)
    fire('pointermove', 700, 500)
    fire('pointerup', 700, 500)
    await nextTick()

    expect(selection.idsOf('nodes')).toEqual(['n1'])
  })

  /** 验证单击画布空白处清空当前选中。 */
  it('点一下空白就清掉选中', async () => {
    const { wrapper, selection } = mountStage()
    selection.select('nodes', 'n1')

    await press(wrapper.get('[data-test="canvas-host"]').element, 60, 500)
    fire('pointerup', 60, 500)
    await nextTick()

    expect(selection.pick.value).toBeNull()
  })
})

/** 验证拉出新连线的创建、命名与取消规则。 */
describe('拉一条新连线', () => {
  /** 验证无端口设备可从任意轮廓位置起线并保存周长参数。 */
  it('从无端口设备的任意轮廓位置起线并保存两端的周长参数', async () => {
    const config = normalizeTwin2dConfig({
      styles: [{ id: 'plain', name: '设备', size: { w: 80, h: 40 } }],
      nodes: [
        { id: 'a', styleId: 'plain', x: 100, y: 100, w: 80, h: 40 },
        { id: 'b', styleId: 'plain', x: 300, y: 100, w: 80, h: 40 },
      ],
    })
    const { wrapper, doc } = mountStage(config)

    await dragBy(
      nodeAt(wrapper, 'a'),
      { x: 180, y: 110 },
      { x: 300, y: 110 },
      4,
    )

    const reopened = normalizeTwin2dConfig(doc.config.value)
    expect(reopened.edges.at(0)).toMatchObject({
      from: { nodeId: 'a', portId: '', t: 0.313 },
      to: { nodeId: 'b', portId: '', t: 0.938 },
      waypoints: [],
    })
    expect(reopened.nodes.at(0)).toMatchObject({ x: 100, y: 100 })
  })
  /** 验证从节点端口拖至另一节点可新增连线。 */
  it('从端口拉到另一个节点上就多出一条', async () => {
    const { wrapper, doc, selection } = mountStage()
    selection.select('nodes', 'n1')
    await nextTick()

    await dragBy(
      portAt(wrapper, 'n1', 'b'),
      { x: 140, y: 110 },
      { x: 320, y: 110 },
      3,
    )

    expect(doc.config.value.edges).toHaveLength(3)
  })

  /** 验证新连线使用统一前缀并在创建后自动选中。 */
  it('新连线的 id 带连线前缀，拉完选中它', async () => {
    const { wrapper, doc, selection } = mountStage()
    selection.select('nodes', 'n1')
    await nextTick()

    await dragBy(
      portAt(wrapper, 'n1', 'b'),
      { x: 140, y: 110 },
      { x: 320, y: 110 },
      3,
    )

    const added = doc.config.value.edges.at(-1)
    expect(added?.id.startsWith(`${TWIN_2D_EDGE_ID_PREFIX}-`)).toBe(true)
    expect(selection.idsOf('edges')).toEqual([added?.id])
  })

  /** 验证拉线松手在空白处不新增连线或撤销步。 */
  it('拉到空白处什么都不落', async () => {
    const { wrapper, doc, selection } = mountStage()
    selection.select('nodes', 'n1')
    await nextTick()

    await dragBy(
      portAt(wrapper, 'n1', 'b'),
      { x: 140, y: 110 },
      { x: 600, y: 500 },
      3,
    )

    expect(doc.config.value.edges).toHaveLength(2)
    expect(doc.canUndo.value).toBe(false)
  })
})

/** 验证标注元素的选中与单次手势提交契约。 */
describe('标注', () => {
  /** 验证按下标注命中面时选中对应标注。 */
  it('按在一条标注上就选中它', async () => {
    const { wrapper, selection } = mountStage()

    await press(hitAt(wrapper, 'mark-hit', 'm1'), 70, 420)
    fire('pointerup', 70, 420)
    await nextTick()

    expect(selection.idsOf('marks')).toEqual(['m1'])
  })

  /** 验证多帧拖动标注仅上抛一次配置变更。 */
  it('拖一条标注走了很多帧，也只上抛一次整份配置', async () => {
    const { wrapper, doc, changes } = mountStage()

    await dragBy(
      hitAt(wrapper, 'mark-hit', 'm1'),
      { x: 70, y: 420 },
      { x: 130, y: 420 },
      5,
    )

    expect(changes()).toBe(1)
    expect(markX(doc, 'm1')).toBe(100)
  })
})

/** 验证连线选中、双击插点与端点把手拖动契约。 */
describe('连线', () => {
  /** 验证按下连线命中带时选中对应连线。 */
  it('按在一条连线上就选中它', async () => {
    const { wrapper, selection } = mountStage()

    await press(hitAt(wrapper, 'edge-hit', 'e1'), 200, 110)
    fire('pointerup', 200, 110)
    await nextTick()

    expect(selection.idsOf('edges')).toEqual(['e1'])
  })

  /** 验证双击连线命中带时仅向目标连线插入拐点。 */
  it('双击线上一点就插一个拐点', async () => {
    const { wrapper, doc } = mountStage()

    hitAt(wrapper, 'edge-hit', 'e1').dispatchEvent(
      Object.assign(
        new MouseEvent('dblclick', {
          clientX: 220,
          clientY: 110,
          bubbles: true,
        }),
        { _vts: Date.now() + STAMP_AHEAD_MS },
      ),
    )
    await nextTick()

    expect(doc.config.value.edges[0]?.waypoints).toHaveLength(1)
    expect(doc.config.value.edges[1]?.waypoints).toHaveLength(0)
  })

  /** 验证拖动端点把手期间连线路径实时跟随草稿。 */
  it('拖一端的把手时连线跟着草稿走，不是只有把手在动', async () => {
    const { wrapper, selection } = mountStage()
    selection.select('edges', 'e1')
    await nextTick()
    const before = wrapper
      .get('[data-test="edge-hit"][data-id="e1"]')
      .attributes('d')

    await press(endHandle(wrapper), 300, 110)
    fire('pointermove', 320, 130)
    await nextTick()

    expect(
      wrapper.get('[data-test="edge-hit"][data-id="e1"]').attributes('d'),
    ).not.toBe(before)
  })

  /** 验证拖动连线端点把手仅产生一步撤销记录。 */
  it('拖一端的把手，一手势也只落一步撤销', async () => {
    const { wrapper, doc, selection, changes } = mountStage()
    selection.select('edges', 'e1')
    await nextTick()

    await dragBy(endHandle(wrapper), { x: 300, y: 110 }, { x: 320, y: 120 }, 4)

    expect(changes()).toBe(1)
    expect(doc.config.value.edges[0]?.to.portId).toBe('')
  })
})

/** 验证调色板样式拖放到画布上的节点创建与边界夹紧。 */
describe('调色板拖放', () => {
  /** 验证放下样式时在网格吸附位置新增节点。 */
  it('松手就在落点上加一个节点，落点吸到网格上', async () => {
    const { wrapper, doc, changes } = mountStage()

    drop(wrapper, 's1', { x: 247, y: 133 })
    await nextTick()

    const added = doc.config.value.nodes.at(-1)
    expect(doc.config.value.nodes).toHaveLength(3)
    expect(added?.styleId).toBe('s1')
    expect({ x: added?.x, y: added?.y }).toEqual({ x: 220, y: 120 })
    expect(changes()).toBe(1)
  })

  /** 验证拖放新增节点后自动切换为选中该节点。 */
  it('新加的那一个接着被选中，右栏不会还停在上一个上', async () => {
    const { wrapper, doc, selection } = mountStage()
    selection.select('nodes', 'n1')

    drop(wrapper, 's1', { x: 247, y: 133 })
    await nextTick()

    expect(selection.idsOf('nodes')).toEqual([
      doc.config.value.nodes.at(-1)?.id,
    ])
  })

  /** 验证落点超出画布范围时将新节点夹紧至画布内。 */
  it('落在画布外的那一手夹到整只盒都在画布里', async () => {
    const { wrapper, doc } = mountStage()

    drop(wrapper, 's1', { x: 9000, y: -400 })
    await nextTick()

    const added = doc.config.value.nodes.at(-1)
    expect({ x: added?.x, y: added?.y }).toEqual({
      x: CONFIG.canvas.width - STYLE.size.w,
      y: 0,
    })
  })

  /** 验证拖放不存在的样式标识时不修改文档。 */
  it('样式落不到就整手作废，撤销栈上也不多一格', async () => {
    const { wrapper, doc, changes } = mountStage()

    drop(wrapper, '没这份样式', { x: 247, y: 133 })
    await nextTick()

    expect(doc.config.value.nodes).toHaveLength(2)
    expect(changes()).toBe(0)
  })
})

// 含旋转节点的基础测试文档
const TURNED: Twin2dConfig = normalizeTwin2dConfig({
  ...CONFIG,
  nodes: [
    { id: 'n1', styleId: 's1', x: 100, y: 100, w: 40, h: 20, rotate: 90 },
    { id: 'n2', styleId: 's1', x: 300, y: 100, w: 40, h: 20 },
  ],
})

/** 验证拖动节点期间关联连线的实时跟随与提交一致性。 */
describe('拖节点时连线跟手', () => {
  /** 验证拖动途中连线路径实时变化且暂未提交变更。 */
  it('拖动途中连线就跟着走，这时还一次都没落库', async () => {
    const { wrapper, changes } = mountStage()
    const before = edgePath(wrapper, 'e1')

    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointermove', 170, 110)
    await nextTick()

    expect(edgePath(wrapper, 'e1')).not.toBe(before)
    expect(changes()).toBe(0)
  })

  /** 验证拖动预览路径与松手提交后的路径完全一致。 */
  it('跟手画出来的与松手落库之后画出来的一模一样', async () => {
    const { wrapper } = mountStage()

    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointermove', 170, 110)
    await nextTick()
    const during = edgePath(wrapper, 'e1')
    fire('pointerup', 170, 110)
    await nextTick()

    expect(edgePath(wrapper, 'e1')).toBe(during)
  })

  /** 验证双端节点同时拖动时关联连线同步跟随。 */
  it('两头都在拖的那条线也跟手，两端一起挪', async () => {
    const { wrapper, selection, changes } = mountStage()
    selection.selectMany('nodes', ['n1', 'n2'], false)
    await nextTick()
    const before = { e1: edgePath(wrapper, 'e1'), e2: edgePath(wrapper, 'e2') }

    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointermove', 110, 170)
    await nextTick()

    expect(edgePath(wrapper, 'e1')).not.toBe(before.e1)
    expect(edgePath(wrapper, 'e2')).not.toBe(before.e2)
    expect(changes()).toBe(0)
  })

  /** 验证旋转节点的拖动预览与提交连线路径一致。 */
  it('转过 90° 的节点跟手画出来的也与落库之后一致', async () => {
    const { wrapper } = mountStage(TURNED)

    await press(nodeAt(wrapper, 'n1'), 110, 110)
    fire('pointermove', 170, 150)
    await nextTick()
    const during = edgePath(wrapper, 'e1')
    fire('pointerup', 170, 150)
    await nextTick()

    expect(edgePath(wrapper, 'e1')).toBe(during)
  })

  /** 验证松手后清空草稿并正确响应后续撤销操作。 */
  it('松手之后回到文档态，草稿不会赖着不走', async () => {
    const { wrapper, doc } = mountStage()
    await dragBy(
      nodeAt(wrapper, 'n1'),
      { x: 110, y: 110 },
      { x: 170, y: 110 },
      4,
    )
    const after = edgePath(wrapper, 'e1')

    doc.undo()
    await nextTick()

    expect(edgePath(wrapper, 'e1')).not.toBe(after)
  })
})
