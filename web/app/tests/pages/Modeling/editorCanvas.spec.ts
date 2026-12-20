/** @fileoverview 建模画布组件的节点渲染、连线交互、框选、拖拽落件、吸附对齐、缩放工具条与边层尺寸测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import EditorCanvas from '@/pages/Modeling/Canvas/components/EditorCanvas.vue'
import {
  OBSERVATION_MIME,
  OPERATOR_MIME,
  WIDE_OPERATOR_MIME,
} from '@/pages/Modeling/Canvas/scripts/dragMime'
import type { NodeRuntime } from '@/pages/Modeling/Canvas/scripts/nodeState'

/**
 * 构造指定编码与端口列表的测试算子定义。
 * @param code 算子编码
 * @param inputs 输入端口名称列表
 * @param outputs 输出端口名称列表
 */
function operator(
  code: string,
  inputs: string[],
  outputs: string[],
): ModelingOperator {
  /**
   * 构造默认帧契约端口定义。
   * @param name 端口名称
   */
  const port = (name: string) => ({
    name,
    contract: 'frame',
    label: name,
    is_required: true,
    description: '',
  })
  return {
    code,
    name: code,
    description: '',
    category: 'preprocess',
    spec_version: '1',
    icon: 'workflow',
    inputs: inputs.map(port),
    outputs: outputs.map(port),
    config_schema: {},
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: 'json',
  }
}

// 预置源与中间算子映射表
const OPERATORS = new Map<string, ModelingOperator>([
  ['src', operator('src', [], ['out'])],
  ['mid', operator('mid', ['in'], ['out'])],
])

// 默认双节点测试画布图
const GRAPH: ModelingGraph = {
  format_version: '1',
  nodes: [
    {
      id: 'a',
      operator: 'src',
      alias: '',
      position: { left: 0, top: 0 },
      config: {},
    },
    {
      id: 'b',
      operator: 'mid',
      alias: '',
      position: { left: 300, top: 0 },
      config: {},
    },
  ],
  edges: [],
}

// 含观察图卡片的测试画布图
const OBSERVED_GRAPH: ModelingGraph = {
  ...GRAPH,
  format_version: '1.1',
  observations: [
    {
      id: 'o',
      kind: 'missing_rate',
      source_node: 'a',
      source_port: 'out',
      columns: [],
      position: { left: 10, top: 20 },
    },
  ],
}

/**
 * 挂载画布组件用于交互测试。
 * @param over 可选覆盖的组件属性
 */
function open(
  over: {
    isReadonly?: boolean
    graph?: ModelingGraph
    isSnapping?: boolean
    selection?: { nodes: string[]; edges: string[] }
  } = {},
) {
  return mount(EditorCanvas, {
    attachTo: document.body,
    props: {
      graph: over.graph ?? GRAPH,
      operators: OPERATORS,
      runtime: new Map<string, NodeRuntime>(),
      selection: over.selection ?? { nodes: [], edges: [] },
      isReadonly: over.isReadonly ?? false,
      isSnapping: over.isSnapping ?? false,
    },
  })
}

/**
 * 派发全局指针移动事件。
 * @param left 指针横坐标
 * @param top 指针纵坐标
 */
function move(left: number, top: number): void {
  window.dispatchEvent(
    new PointerEvent('pointermove', { clientX: left, clientY: top }),
  )
}

/**
 * 派发指针抬起事件。
 * @param target 接收事件的目标对象
 */
function up(target: EventTarget = window): void {
  target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证画布基础渲染、选择、拖拽、连线、框选与只读交互。 */
describe('画布组件', () => {
  /** 验证每个图节点均渲染为对应卡片。 */
  it('每个节点都渲染成一张卡片', () => {
    const wrapper = open()

    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(2)
  })

  /** 验证按下节点卡片时触发单选事件。 */
  it('按在卡片上是选中它', async () => {
    const wrapper = open()

    await wrapper.findAll('.dt-ml-canvas__node')[0]?.trigger('pointerdown')

    expect(wrapper.emitted('pickNode')?.[0]).toEqual(['a', false])
  })

  /** 验证按住 shift 点击卡片时触发加选事件。 */
  it('按住 shift 是加选', async () => {
    const wrapper = open()

    await wrapper
      .findAll('.dt-ml-canvas__node')[0]
      ?.trigger('pointerdown', { shiftKey: true })

    expect(wrapper.emitted('pickNode')?.[0]).toEqual(['a', true])
  })

  /** 验证拖动节点仅在松手时提交一次位置更新。 */
  it('拖一段之后只在松手时提交一次位置', async () => {
    const wrapper = open()
    await wrapper.findAll('.dt-ml-canvas__node')[0]?.trigger('pointerdown', {
      clientX: 0,
      clientY: 0,
    })

    move(40, 30)
    move(60, 50)
    up()

    expect(wrapper.emitted('moveNodes')).toHaveLength(1)
  })

  /** 验证从输出接点按下移动时进入拉线状态而非移动卡片。 */
  it('按住输出接点是拉线，不是拖整张卡片', async () => {
    const wrapper = open()
    const port = wrapper.find('.dt-ml-node__port--out')

    await port.trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(150, 0)

    expect(wrapper.emitted('moveNodes')).toBeUndefined()
    expect(wrapper.find('.dt-ml-edges__line--pending').exists()).toBe(true)
  })

  /** 验证拉线落到合法输入接点时触发连接事件。 */
  it('连到合法的入口上就发 connect', async () => {
    const wrapper = open()
    const out = wrapper.findAll('.dt-ml-node__port--out')[0]
    const into = wrapper.find('.dt-ml-node__port--in')

    await out?.trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(300, 0)
    up(into.element)

    expect(wrapper.emitted('connect')?.[0]).toEqual([
      { node: 'a', port: 'out', side: 'out' },
      { node: 'b', port: 'in', side: 'in' },
    ])
  })

  /** 验证连线指向自身时拒绝连接并上抛提示信息。 */
  it('连回自己身上时不连，并把人话交给页面去弹', async () => {
    const wrapper = open()
    const node = wrapper.findAll('.dt-ml-canvas__node')[1]
    const out = node?.find('.dt-ml-node__port--out')
    const into = node?.find('.dt-ml-node__port--in')

    await out?.trigger('pointerdown', { clientX: 300, clientY: 0 })
    move(300, 0)
    if (into !== undefined) up(into.element)

    expect(wrapper.emitted('connect')).toBeUndefined()
    expect(String(wrapper.emitted('reject')?.[0]?.[0])).toContain('自己')
  })

  /** 验证空白处拖动时进行框选并报告命中节点列表。 */
  it('在空白处拖是框选，松手时给出落在框里的节点', async () => {
    const wrapper = open()
    const surface = wrapper.find('.dt-ml-canvas')

    await surface.trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(400, 200)
    up()

    expect(wrapper.emitted('boxSelect')?.[0]?.[0]).toEqual(['a', 'b'])
  })

  /** 验证局部框选仅包含落在框内的节点。 */
  it('框只圈住一个时另一个不算命中', async () => {
    const wrapper = open()
    const surface = wrapper.find('.dt-ml-canvas')

    await surface.trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(100, 200)
    up()

    expect(wrapper.emitted('boxSelect')?.[0]?.[0]).toEqual(['a'])
  })

  /** 验证点击空白画布触发清空选择事件。 */
  it('点空白处先清掉选中', async () => {
    const wrapper = open()

    await wrapper.find('.dt-ml-canvas').trigger('pointerdown')

    expect(wrapper.emitted('pickNothing')).toHaveLength(1)
  })

  /** 验证只读模式下无法拖动节点位置。 */
  it('只读时拖不动节点，空白处只能平移', async () => {
    const wrapper = open({ isReadonly: true })
    await wrapper.findAll('.dt-ml-canvas__node')[0]?.trigger('pointerdown', {
      clientX: 0,
      clientY: 0,
    })

    move(60, 50)
    up()

    expect(wrapper.emitted('moveNodes')).toBeUndefined()
  })

  /** 验证只读模式下无法从接点发起拉线。 */
  it('只读时按接点也拉不出线来', async () => {
    const wrapper = open({ isReadonly: true })

    await wrapper
      .find('.dt-ml-node__port--out')
      .trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(150, 0)

    expect(wrapper.find('.dt-ml-edges__line--pending').exists()).toBe(false)
  })

  /** 验证滚轮事件可调整画布缩放比例。 */
  it('滚轮缩放，画布跟着换比例', async () => {
    const wrapper = open()
    const before = wrapper.find('.dt-ml-canvas__world').attributes('style')

    await wrapper.find('.dt-ml-canvas').trigger('wheel', { deltaY: -100 })

    expect(wrapper.find('.dt-ml-canvas__world').attributes('style')).not.toBe(
      before,
    )
  })

  /** 验证已有连线渲染并支持点击选中。 */
  it('已有的边画成一条线，点它就选中', async () => {
    const wrapper = open({
      graph: {
        ...GRAPH,
        edges: [
          {
            id: 'a:out->b:in',
            from_node: 'a',
            from_port: 'out',
            to_node: 'b',
            to_port: 'in',
          },
        ],
      },
    })

    await wrapper.find('.dt-ml-edges__hit').trigger('pointerdown')

    expect(wrapper.emitted('pickEdge')?.[0]).toEqual(['a:out->b:in'])
  })

  /** 验证缺失端点的无效连线不会渲染。 */
  it('两端认不出来的边不画，而不是画到原点去', () => {
    const wrapper = open({
      graph: {
        ...GRAPH,
        edges: [
          {
            id: '幽灵',
            from_node: '不存在',
            from_port: 'out',
            to_node: 'b',
            to_port: 'in',
          },
        ],
      },
    })

    expect(wrapper.findAll('.dt-ml-edges__line')).toHaveLength(0)
  })
})

/**
 * 构造可读取指定算子编码的拖拽传输对象。
 * @param code 算子编码
 * @param types 拖拽数据类型列表
 */
function transfer(code: string, types: string[] = [OPERATOR_MIME]) {
  return {
    types,
    dropEffect: '',
    effectAllowed: '',
    getData: (type: string) => (type === OPERATOR_MIME ? code : ''),
    setData: () => undefined,
  }
}

/**
 * 构造观察图拖拽事件载荷。
 * @param kind 观察图类型
 * @param type 拖拽 MIME 类型
 */
function observerDrag(kind: string, type = OBSERVATION_MIME) {
  const dataTransfer = new DataTransfer()
  dataTransfer.setData(type, kind)
  return { dataTransfer, clientX: 301, clientY: 207 }
}

/** 验证从面板拖入观察图时的落点与来源预选逻辑。 */
describe('从面板拖入观察图', () => {
  /** 验证观察图拖拽虚框与吸附落点共用观察卡尺寸。 */
  it('拖过空白时虚框和吸附落点共用观察卡尺寸；松手只发起观察图选择', async () => {
    const wrapper = open({ isSnapping: true })
    const canvas = wrapper.get('.dt-ml-canvas')
    const drag = observerDrag('time_series')
    await canvas.trigger('dragover', drag)
    const ghost = wrapper.get<HTMLElement>('.dt-ml-canvas__ghost').element.style
    expect([ghost.width, ghost.height, ghost.left, ghost.top]).toEqual([
      '320px',
      '224px',
      '144px',
      '96px',
    ])
    expect(drag.dataTransfer.dropEffect).toBe('copy')
    await canvas.trigger('drop', drag)
    expect(wrapper.emitted('dropObserver')).toEqual([
      ['time_series', { left: 144, top: 96 }],
    ])
    expect(wrapper.emitted('dropOperator')).toBeUndefined()
    expect(wrapper.find('.dt-ml-canvas__ghost').exists()).toBe(false)
  })
  /** 验证落在输出口时保留具名输出，其余部位仅预选节点。 */
  it('保留命中的具名输出；落在卡片图标或输入口只预选计算节点', async () => {
    const wrapper = open()
    const card = wrapper.get('[data-node-id="b"]')
    const drag = observerDrag('missing_rate')
    await card
      .get('[data-port-side="out"] [data-port-anchor]')
      .trigger('drop', drag)
    await card.get('header svg').trigger('drop', drag)
    await card
      .get('[data-port-side="in"] [data-port-anchor]')
      .trigger('drop', drag)
    const at = { left: 141, top: 95 }
    expect(wrapper.emitted('dropObserver')).toEqual([
      ['missing_rate', at, 'b', 'out'],
      ['missing_rate', at, 'b'],
      ['missing_rate', at, 'b'],
    ])
  })
  /** 验证已有观察卡不作为新观察图的来源预选。 */
  it('已有观察卡不作为另一张观察图的来源', async () => {
    const wrapper = open({ graph: OBSERVED_GRAPH })
    await wrapper
      .get('[data-observation-id="o"]')
      .trigger('drop', observerDrag('missing_rate'))
    expect(wrapper.emitted('dropObserver')).toEqual([
      ['missing_rate', { left: 141, top: 95 }],
    ])
  })
  /** 验证外部文字、未知图型与只读模式忽略观察图投放。 */
  it('外部文字、未知图型及只读模式均不新增图卡', async () => {
    const wrapper = open()
    const canvas = wrapper.get('.dt-ml-canvas')
    await canvas.trigger('drop', observerDrag('time_series', 'text/plain'))
    await canvas.trigger('drop', observerDrag('unknown'))
    await wrapper.setProps({ isReadonly: true })
    const drag = observerDrag('missing_rate')
    await canvas.trigger('dragover', drag)
    expect(wrapper.find('.dt-ml-canvas__ghost').exists()).toBe(false)
    await canvas.trigger('drop', drag)
    expect(wrapper.emitted('dropObserver')).toBeUndefined()
    expect(wrapper.emitted('dropOperator')).toBeUndefined()
  })
})

/** 验证从节点输出口回连观察卡时的允许高亮与投放结果一致。 */
it.each([
  { node: 'a', permitted: true },
  { node: 'b', permitted: false },
])(
  '从 $node 的输出回连时，观察卡高亮与松手结果相符',
  async ({ node, permitted }) => {
    const wrapper = open({ graph: OBSERVED_GRAPH })
    await wrapper.setProps({
      observerState: {
        runLabel: '',
        isStale: false,
        pollError: null,
        errors: new Map(),
        check: {
          is_valid: true,
          issues: [],
          known_columns: {},
          observation_kinds: {
            a: { out: ['missing_rate'] },
            b: { out: ['time_series'] },
          },
        },
      },
    })
    const port = wrapper.get(`[data-node-id="${node}"] [data-port-side="out"]`)
    const anchor = wrapper.get('[data-port-node="o"][data-port-name="observe"]')
    await port.trigger('pointerdown')
    expect(anchor.classes().includes('dt-observer-card__anchor--active')).toBe(
      permitted,
    )
    move(300, 0)
    up(anchor.element)
    expect(wrapper.emitted('observe') ?? []).toEqual(
      permitted ? [[node, 'out', 'o']] : [],
    )
    expect(wrapper.emitted('reject') ?? []).toHaveLength(permitted ? 0 : 1)
    wrapper.unmount()
  },
)

/** 验证从算子面板拖入画布时的落点预览与投放校验。 */
describe('从算子面板拖进来', () => {
  /** 验证合法算子拖拽松手后在对应位置落件。 */
  it('松手落在哪就在哪落一张卡片', async () => {
    const wrapper = open()

    await wrapper.find('.dt-ml-canvas').trigger('drop', {
      clientX: 300,
      clientY: 200,
      dataTransfer: transfer('mid'),
    })

    const dropped = wrapper.emitted('dropOperator')?.[0]
    expect(dropped?.[0]).toBe('mid')
    expect(dropped?.[1]).toEqual({ left: 300 - 128, top: 200 - 80 })
  })

  /** 验证非算子自定义 MIME 拖拽不会新增节点。 */
  it('不是自定义 MIME 就不落件', async () => {
    const wrapper = open()

    await wrapper.find('.dt-ml-canvas').trigger('drop', {
      clientX: 10,
      clientY: 10,
      dataTransfer: { getData: () => '', dropEffect: '' },
    })

    expect(wrapper.emitted('dropOperator')).toBeUndefined()
  })

  /** 验证只读模式下算子拖拽不会触发落件。 */
  it('只读时拖进来也不落件', async () => {
    const wrapper = open({ isReadonly: true })

    await wrapper.find('.dt-ml-canvas').trigger('drop', {
      clientX: 10,
      clientY: 10,
      dataTransfer: transfer('mid'),
    })

    expect(wrapper.emitted('dropOperator')).toBeUndefined()
  })

  /** 验证合法算子拖过画布时展示落点预览框。 */
  it('拖到画布上空时先把卡片将落在哪儿画出来', async () => {
    const wrapper = open()

    await wrapper.find('.dt-ml-canvas').trigger('dragover', {
      clientX: 300,
      clientY: 200,
      dataTransfer: transfer('mid'),
    })

    expect(wrapper.find('.dt-ml-canvas__ghost').exists()).toBe(true)
  })

  /** 验证外部文件或文字拖过画布时不展示落点框。 */
  it('从别处拖来的文件或文字不画落点框，光标标成不可放', async () => {
    const wrapper = open()
    const foreign = transfer('', ['Files'])

    await wrapper.find('.dt-ml-canvas').trigger('dragover', {
      clientX: 300,
      clientY: 200,
      dataTransfer: foreign,
    })

    expect(wrapper.find('.dt-ml-canvas__ghost').exists()).toBe(false)
    expect(foreign.dropEffect).toBe('none')
  })

  /** 验证拖拽离开画布后隐藏落点预览框。 */
  it('拖出画布之后那个落点框收掉', async () => {
    const wrapper = open()
    await wrapper.find('.dt-ml-canvas').trigger('dragover', {
      clientX: 1,
      clientY: 1,
      dataTransfer: transfer('mid'),
    })

    await wrapper.find('.dt-ml-canvas').trigger('dragleave')

    expect(wrapper.find('.dt-ml-canvas__ghost').exists()).toBe(false)
  })
})

/** 验证松手落在目标卡片主体时自动匹配兼容端口完成连线。 */
describe('松手落在卡片上也算连上', () => {
  /** 验证松手落在下游卡片空白区域时自动选取契约相符入口。 */
  it('落在下游卡片的空白处，替用户挑一个契约相符的入口', async () => {
    const wrapper = open()
    const out = wrapper.findAll('.dt-ml-node__port--out')[0]
    const card = wrapper.findAll('.dt-ml-canvas__node')[1]

    await out?.trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(300, 0)
    if (card !== undefined) up(card.element)

    expect(wrapper.emitted('connect')?.[0]?.[1]).toEqual({
      node: 'b',
      port: 'in',
      side: 'in',
    })
  })

  /** 验证从输入口反向拖至输出口同样完成连线。 */
  it('从入口反着往回拉也认', async () => {
    const wrapper = open()
    const into = wrapper.find('.dt-ml-node__port--in')
    const out = wrapper.findAll('.dt-ml-node__port--out')[0]

    await into.trigger('pointerdown', { clientX: 300, clientY: 0 })
    move(0, 0)
    if (out !== undefined) up(out.element)

    expect(wrapper.emitted('connect')?.[0]).toEqual([
      { node: 'a', port: 'out', side: 'out' },
      { node: 'b', port: 'in', side: 'in' },
    ])
  })

  /** 验证拉线期间高亮显示可连接的端口。 */
  it('拉线时接得住的口高亮起来', async () => {
    const wrapper = open()

    await wrapper
      .findAll('.dt-ml-node__port--out')[0]
      ?.trigger('pointerdown', { clientX: 0, clientY: 0 })
    move(150, 0)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.dt-ml-node__port--open').exists()).toBe(true)
  })
})

/** 验证画布节点与空白处右键菜单事件载荷。 */
describe('右键', () => {
  /** 验证在卡片上右键时携带目标节点标识与坐标。 */
  it('在卡片上右键，落点带上是哪个节点', async () => {
    const wrapper = open()

    await wrapper.findAll('.dt-ml-canvas__node')[0]?.trigger('contextmenu', {
      clientX: 40,
      clientY: 50,
    })

    expect(wrapper.emitted('openMenu')?.[0]).toEqual([
      { x: 40, y: 50 },
      { nodeId: 'a', edgeId: null },
    ])
  })

  /** 验证在空白处右键时节点与边标识均为空。 */
  it('在空白处右键，两个身份都是空', async () => {
    const wrapper = open()

    await wrapper.find('.dt-ml-canvas').trigger('contextmenu')

    expect(wrapper.emitted('openMenu')?.[0]?.[1]).toEqual({
      nodeId: null,
      edgeId: null,
    })
  })
})

/** 验证拖动节点时的吸附参考线显示开关。 */
describe('吸附', () => {
  /** 验证开启吸附且贴近邻居边界时显示对齐参考线。 */
  it('开着吸附时贴近邻居会吸上去，并画一条参考线', async () => {
    const wrapper = open({ isSnapping: true })
    await wrapper.findAll('.dt-ml-canvas__node')[0]?.trigger('pointerdown', {
      clientX: 0,
      clientY: 0,
    })

    move(297, 0)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.dt-ml-canvas__guide').exists()).toBe(true)
  })

  /** 验证关闭吸附时不展示对齐参考线。 */
  it('关掉吸附时不画参考线，位移原样', async () => {
    const wrapper = open({ isSnapping: false })
    await wrapper.findAll('.dt-ml-canvas__node')[0]?.trigger('pointerdown', {
      clientX: 0,
      clientY: 0,
    })

    move(297, 0)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.dt-ml-canvas__guide').exists()).toBe(false)
  })
})

/** 验证选中节点卡片的层级高于未选中卡片。 */
describe('层序', () => {
  /** 验证选中节点渲染在更上层以便操作接点。 */
  it('选中的卡片压在上面', () => {
    const wrapper = open({ selection: { nodes: ['b'], edges: [] } })

    const layers = wrapper
      .findAll('.dt-ml-canvas__node')
      .map((el) => el.attributes('style') ?? '')
    expect(layers[1]).toContain('z-index: 2')
    expect(layers[0]).toContain('z-index: 1')
  })
})

/**
 * 查找工具条上指定无障碍标签的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮的无障碍标签
 */
function tool(wrapper: ReturnType<typeof open>, label: string) {
  return wrapper.find(`[aria-label="${label}"]`)
}

/** 验证画布工具条缩放、整理、吸附开关及滚轮方向。 */
describe('工具条', () => {
  /** 验证缩小画布后节点仍展示参数摘要并可打开参数面板。 */
  it('缩小画布后，节点仍显示参数摘要并可打开参数', async () => {
    const wrapper = open()
    const source = {
      ...operator('src', [], ['out']),
      config_schema: {
        type: 'object',
        properties: { limit: { type: 'integer', title: '上限', default: 3 } },
      },
    }
    await wrapper.setProps({
      operators: new Map([...OPERATORS, ['src', source]]),
    })
    const card = wrapper.get('[data-node-id="a"]')
    expect(card.get('.dt-ml-node__settings').text()).toContain('上限3')

    await tool(wrapper, '缩小').trigger('click')
    await tool(wrapper, '缩小').trigger('click')
    expect(tool(wrapper, '回到 100%').text()).toBe('64%')
    expect(card.get('.dt-ml-node__settings').text()).toContain('上限3')
    await card.get('.dt-ml-node__actions button').trigger('click')

    expect(wrapper.emitted('openConfig')).toEqual([['a']])
    wrapper.unmount()
  })

  /** 验证放大和缩小按钮实际改变画布缩放比例。 */
  it('放大与缩小真的改画布比例', async () => {
    const wrapper = open()
    /** 读取当前画布世界容器的内联样式字符串。 */
    const world = () =>
      wrapper.find('.dt-ml-canvas__world').attributes('style') ?? ''
    const before = world()

    await tool(wrapper, '放大').trigger('click')
    const zoomedIn = world()
    await tool(wrapper, '缩小').trigger('click')

    expect(zoomedIn).not.toBe(before)
    expect(world()).not.toBe(zoomedIn)
  })

  /** 验证回到 100% 按钮将画布比例恢复为 1。 */
  it('「回到 100%」把比例拨回 1', async () => {
    const wrapper = open()
    await tool(wrapper, '放大').trigger('click')

    await tool(wrapper, '回到 100%').trigger('click')

    expect(wrapper.find('.dt-ml-canvas__world').attributes('style')).toContain(
      'scale(1)',
    )
  })

  /** 验证一键整理与吸附开关按钮派发对应事件。 */
  it('一键整理与吸附开关交给页面去做', async () => {
    const wrapper = open()

    await tool(wrapper, '一键整理').trigger('click')
    await tool(wrapper, '吸附对齐').trigger('click')

    expect(wrapper.emitted('autoLayout')).toHaveLength(1)
    expect(wrapper.emitted('toggleSnap')).toHaveLength(1)
  })

  /** 验证空画布时适应视图与一键整理按钮不可用。 */
  it('空图时「适应视图」与「一键整理」都点不动', () => {
    const wrapper = open({
      graph: { format_version: '1', nodes: [], edges: [] },
    })

    expect(tool(wrapper, '适应视图').attributes('disabled')).toBeDefined()
    expect(tool(wrapper, '一键整理').attributes('disabled')).toBeDefined()
  })

  /** 验证滚轮向前滚动时放大画布比例。 */
  it('滚轮往前推是放大', async () => {
    const wrapper = open()

    await wrapper.find('.dt-ml-canvas').trigger('wheel', { deltaY: -100 })

    const style = wrapper.find('.dt-ml-canvas__world').attributes('style') ?? ''
    const zoom = Number(/scale\(([\d.]+)\)/.exec(style)?.[1] ?? '1')
    expect(zoom).toBeGreaterThan(1)
  })
})

// 边层组件源码路径
const EDGE_LAYER_PATH = join(
  process.cwd(),
  'app/src/pages/Modeling/Canvas/components/EdgeLayer.vue',
)

// 含单条连线的测试画布图
const WIRED: ModelingGraph = {
  ...GRAPH,
  edges: [
    {
      id: 'a:out->b:in',
      from_node: 'a',
      from_port: 'out',
      to_node: 'b',
      to_port: 'in',
    },
  ],
}

/** 验证边层 SVG 使用显式非零宽高并允许溢出绘制。 */
describe('边层 SVG 的尺寸', () => {
  /** 验证边层挂载时具有非零显式宽高属性。 */
  it('挂在画布上时带着非零的显式宽高，而不是父容器的百分比', () => {
    const wrapper = open({ graph: WIRED })
    const svg = wrapper.find('.dt-ml-edges')

    expect(Number(svg.attributes('width'))).toBeGreaterThan(0)
    expect(Number(svg.attributes('height'))).toBeGreaterThan(0)
  })

  /** 验证边层样式不使用百分比宽高且设置溢出可见。 */
  it('样式里不给这一层写百分比宽高，且视口外的线靠 overflow 放出来', () => {
    const source = readFileSync(EDGE_LAYER_PATH, 'utf8')
    const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(source)?.[1] ?? ''

    expect(style).not.toMatch(/(width|height)\s*:\s*100%/)
    expect(style).toMatch(/overflow\s*:\s*visible/)
  })
})

/** 验证多路卡片拖拽预览框与实际落点左上角一致。 */
it('多路卡片拖动时的落点框与落下后的左上角一致', async () => {
  const wrapper = open()
  const wide = operator('wide', ['left', 'right'], ['out'])
  await wrapper.setProps({ operators: new Map([...OPERATORS, ['wide', wide]]) })
  const transferData = transfer('wide', [OPERATOR_MIME, WIDE_OPERATOR_MIME])
  const canvas = wrapper.get('.dt-ml-canvas')
  await canvas.trigger('dragover', {
    clientX: 300,
    clientY: 200,
    dataTransfer: transferData,
  })
  expect(wrapper.get('.dt-ml-canvas__ghost').attributes('style')).toContain(
    '288px',
  )
  await canvas.trigger('drop', {
    clientX: 300,
    clientY: 200,
    dataTransfer: transferData,
  })
  expect(wrapper.emitted('dropOperator')?.[0]).toEqual([
    'wide',
    { left: 156, top: 108 },
  ])
  wrapper.unmount()
})

/** 验证卡片尺寸变化通知后适应视图与重置缩放仍居中对齐。 */
it('卡片经原生只读尺寸通知后可适应视图，回到 100% 时仍围绕原中心', async () => {
  /** 提供固定卡片尺寸的只读矩形实现。 */
  class Bounds implements DOMRectReadOnly {
    /** 返回矩形横坐标。 */
    get x() {
      return 0
    }
    /** 返回矩形纵坐标。 */
    get y() {
      return 0
    }
    /** 返回矩形左边界。 */
    get left() {
      return 0
    }
    /** 返回矩形上边界。 */
    get top() {
      return 0
    }
    /** 返回矩形宽度。 */
    get width() {
      return 256
    }
    /** 返回矩形高度。 */
    get height() {
      return 160
    }
    /** 返回矩形右边界。 */
    get right() {
      return 256
    }
    /** 返回矩形下边界。 */
    get bottom() {
      return 160
    }
    /** 返回矩形的普通对象快照。 */
    toJSON() {
      return { x: 0, y: 0, width: 256, height: 160 }
    }
  }
  /** 立即触发固定尺寸回调的 ResizeObserver 实现。 */
  class BrowserResize implements ResizeObserver {
    /**
     * 创建尺寸观察器实例。
     * @param callback 尺寸变化回调
     */
    constructor(private readonly callback: ResizeObserverCallback) {}
    /** 断开全部观察目标。 */
    disconnect() {}
    /** 取消观察指定目标。 */
    unobserve() {}
    /**
     * 开始观察目标并立即回报固定尺寸。
     * @param target 待观察元素
     */
    observe(target: Element): void {
      this.callback(
        [
          {
            target,
            contentRect: new Bounds(),
            contentBoxSize: [],
            borderBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        this,
      )
    }
  }
  vi.stubGlobal('ResizeObserver', BrowserResize)
  const width = vi
    .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    .mockReturnValue(1208)
  const height = vi
    .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
    .mockReturnValue(720)
  const wrapper = open()
  try {
    await wrapper.vm.$nextTick()
    await tool(wrapper, '适应视图').trigger('click')
    expect(tool(wrapper, '回到 100%').text()).toBe('200%')
    expect(wrapper.get('.dt-ml-canvas__world').attributes('style')).toContain(
      'translate(48px, 172px) scale(2)',
    )
    await tool(wrapper, '回到 100%').trigger('click')
    expect(wrapper.get('.dt-ml-canvas__world').attributes('style')).toContain(
      'translate(326px, 266px) scale(1)',
    )
  } finally {
    wrapper.unmount()
    width.mockRestore()
    height.mockRestore()
    vi.unstubAllGlobals()
  }
})
