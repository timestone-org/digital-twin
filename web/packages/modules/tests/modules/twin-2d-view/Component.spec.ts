/**
 * @fileoverview 验证 2D 孪生模块的渲染契约，包括顶层配置传递、标注分层渲染、
 * 逐槽取数状态呈现、状态与连线取值归一、联动冒泡控制与空文档提示。
 */
import { TWIN_2D_CONFIG_KEY, Twin2dStage } from '@dt/twin2d'
import { DtHelpTip } from '@dt/ui'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import Component from '../../../src/modules/twin-2d-view/Component.vue'

const SERIES_MESSAGE = '序列要异步取数，画布上不展开' // 序列类来源不支持提示文案

const READING_FIELD = 'nodeValues[0].value' // 节点读数绑定字段键
const STATUS_FIELD = 'nodeStatus[0].status' // 节点状态绑定字段键
const EDGE_ACTIVE_FIELD = 'edgeValues[0].active' // 连线活跃状态绑定字段键

// 单读数槽位测试节点样式
const PROBE_STYLE = {
  id: 'probe',
  name: '探针',
  size: { w: 120, h: 60 },
  prims: [{ id: 'reading', kind: 'txt', src: { kind: 'slot', slot: 'temp' } }],
  slots: [{ key: 'temp', label: '温度', unit: '°C', placeholder: '--' }],
}

// 最小单节点测试场景
const SCENE = {
  version: 1,
  canvas: { width: 400, height: 300 },
  styles: [PROBE_STYLE],
  nodes: [{ id: 'n1', styleId: 'probe', x: 20, y: 20, label: '一号' }],
}

// 含派生槽位的测试场景
const DERIVED_SCENE = {
  version: 1,
  canvas: { width: 400, height: 300 },
  styles: [
    {
      id: 'probe',
      name: '探针',
      size: { w: 120, h: 60 },
      prims: [{ id: 'total', kind: 'txt', src: { kind: 'slot', slot: 'sum' } }],
      slots: [
        { key: 'temp', label: '温度', unit: '°C' },
        {
          key: 'sum',
          label: '合计',
          unit: '°C',
          kind: 'derived',
          expr: {
            kind: 'sum',
            of: [
              { kind: 'slot', slot: 'temp' },
              { kind: 'lit', value: 1 },
            ],
          },
        },
      ],
    },
  ],
  nodes: [{ id: 'n1', styleId: 'probe' }],
}

// 含无效槽键引用的测试场景
const DANGLING_SCENE = {
  version: 1,
  canvas: { width: 400, height: 300 },
  styles: [
    {
      id: 'probe',
      name: '探针',
      size: { w: 120, h: 60 },
      prims: [
        { id: 'ghost', kind: 'txt', src: { kind: 'slot', slot: '打错了' } },
      ],
      slots: [{ key: 'temp', label: '温度', placeholder: '--' }],
    },
  ],
  nodes: [{ id: 'n1', styleId: 'probe' }],
}

// 双节点单连线测试场景
const LINKED_SCENE = {
  version: 1,
  canvas: { width: 400, height: 300 },
  styles: [PROBE_STYLE],
  nodes: [
    { id: 'a', styleId: 'probe', x: 20, y: 20 },
    { id: 'b', styleId: 'probe', x: 240, y: 20 },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'a' }, to: { nodeId: 'b' } }],
}

// 含上下层标注的测试场景
const MARKED_SCENE = {
  version: 1,
  canvas: { width: 400, height: 300 },
  styles: [PROBE_STYLE],
  nodes: [{ id: 'n1', styleId: 'probe' }],
  marks: [
    {
      id: 'frame',
      kind: 'rect',
      x: 8,
      y: 8,
      w: 380,
      h: 280,
      text: '一号站房',
      zOrder: 'below',
    },
    {
      id: 'title',
      kind: 'text',
      x: 120,
      y: 4,
      w: 160,
      h: 32,
      text: '系统图',
      zOrder: 'above',
    },
  ],
}

/** 挂载 2D 孪生组件的可选参数。 */
interface RenderOptions {
  config?: Record<string, unknown>
  values?: Record<string, unknown>
  meta?: Record<string, unknown>
  attach?: boolean
}

/**
 * 挂载 2D 孪生视图组件。
 * @param options 挂载配置、绑定值、元数据与附着选项
 */
function render(options: RenderOptions = {}) {
  const props = {
    config: options.config ?? { [TWIN_2D_CONFIG_KEY]: SCENE },
    values: options.values ?? {},
    ...(options.meta === undefined ? {} : { meta: options.meta }),
  }
  return mount(Component, {
    props,
    ...(options.attach === true ? { attachTo: document.body } : {}),
  })
}

/**
 * 读取舞台组件接收的视图配置属性。
 * @param wrapper 组件挂载包装器
 */
function stageView(wrapper: ReturnType<typeof render>): unknown {
  return wrapper.getComponent(Twin2dStage).props('view')
}

/**
 * 读取指定标注层中各标注节点的标识列表。
 * @param wrapper 组件挂载包装器
 * @param layer 标注层名称
 */
function idsOf(wrapper: ReturnType<typeof render>, layer: string): string[] {
  return wrapper
    .findAll(`[data-layer="${layer}"] [data-test="mark"]`)
    .map((node) => node.attributes('data-id') ?? '')
}

/**
 * 读取舞台视口自下而上的图层名称顺序。
 * @param wrapper 组件挂载包装器
 */
function layerOrder(wrapper: ReturnType<typeof render>): (string | null)[] {
  return [...wrapper.get('.t2-stage__viewport').element.children].map((el) =>
    el.getAttribute('data-layer'),
  )
}

/**
 * 读取探针节点的读数文本。
 * @param wrapper 组件挂载包装器
 */
function readingText(wrapper: ReturnType<typeof render>): string {
  return wrapper.get('.t2-node').text()
}

/**
 * 读取探针节点读数图元的内联样式。
 * @param wrapper 组件挂载包装器
 */
function readingStyle(wrapper: ReturnType<typeof render>): string {
  return wrapper.get('.t2-node .t2-prim').attributes('style') ?? ''
}

/**
 * 读取探针节点读数图元的类名列表。
 * @param wrapper 组件挂载包装器
 */
function readingClasses(wrapper: ReturnType<typeof render>): readonly string[] {
  return wrapper.get('.t2-node .t2-prim').classes()
}

enableAutoUnmount(afterEach)

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证七个顶层配置键在模块壳中的解析与传递。 */
describe('七个顶层配置键都在模块壳里读', () => {
  /** 验证标题配置控制统一标题条显示。 */
  it('标题落到统一标题条上，留空就不画标题条', () => {
    const withTitle = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, title: '一号站房' },
    })

    expect(withTitle.text()).toContain('一号站房')
    expect(render().text()).not.toContain('一号站房')
  })

  /** 验证场景文档归一化后传递给舞台渲染。 */
  it('图那一段归一化后交给舞台', () => {
    expect(render().findAll('.t2-node')).toHaveLength(1)
  })

  /** 验证缩放方式传递及非法值回落。 */
  it('缩放方式递给舞台，认不出的值回落完整显示', () => {
    const picked = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, fitMode: 'width' },
    })
    const dirty = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, fitMode: '斜着放' },
    })

    expect(stageView(picked)).toMatchObject({ fitMode: 'width' })
    expect(stageView(dirty)).toMatchObject({ fitMode: 'contain' })
  })

  /** 验证四周留白参数传递并夹取到合法范围。 */
  it('四周留白递给舞台并夹在合法区间里', () => {
    const inRange = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, fitPadding: 12 },
    })
    const tooBig = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, fitPadding: 400 },
    })

    expect(stageView(inRange)).toMatchObject({ fitPadding: 12 })
    expect(stageView(tooBig)).toMatchObject({ fitPadding: 20 })
  })

  /** 验证关闭内置图标集时根元素添加对应标记类。 */
  it('关掉内置图标集时根上挂出那一档的标记', () => {
    const off = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, showSprite: false },
    })

    expect(off.get('.dt-twin2d').classes()).toContain('dt-twin2d--no-sprite')
    expect(render().get('.dt-twin2d').classes()).not.toContain(
      'dt-twin2d--no-sprite',
    )
  })

  /** 验证流动动画开关传递及默认值。 */
  it('流动动画总闸递给舞台，缺省是不动', () => {
    const on = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, animateFlow: true },
    })

    expect(stageView(on)).toMatchObject({ animateFlow: true })
    expect(stageView(render())).toMatchObject({ animateFlow: false })
  })

  /** 验证流动速度传递并夹取到合法范围。 */
  it('流动速度递给舞台并夹在合法区间里', () => {
    const fast = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, flowSpeed: 3 },
    })
    const absurd = render({
      config: { [TWIN_2D_CONFIG_KEY]: SCENE, flowSpeed: 900 },
    })

    expect(stageView(fast)).toMatchObject({ flowSpeed: 3 })
    expect(stageView(absurd)).toMatchObject({ flowSpeed: 5 })
  })
})

/** 验证运行态标注的层级排序与内容绘制。 */
describe('标注在运行态真画得出来', () => {
  /** 验证标注按层级划分且图层顺序符合契约。 */
  it('两档 zOrder 各进各的层，DOM 顺序就是层序', () => {
    const wrapper = render({
      config: { [TWIN_2D_CONFIG_KEY]: MARKED_SCENE },
    })

    expect(idsOf(wrapper, 'marks-below')).toEqual(['frame'])
    expect(idsOf(wrapper, 'marks-above')).toEqual(['title'])
    expect(layerOrder(wrapper)).toEqual([
      'background',
      'pattern',
      'marks-below',
      'edges',
      'nodes',
      'marks-above',
    ])
  })

  /** 验证标注文本与几何属性按配置渲染。 */
  it('标注的文字与几何照文档画', () => {
    const wrapper = render({
      config: { [TWIN_2D_CONFIG_KEY]: MARKED_SCENE },
    })
    const frame = wrapper.get('[data-id="frame"]')

    expect(frame.get('[data-test="mark-label"]').text()).toBe('一号站房')
    expect(frame.get('[data-test="mark-shape"]').attributes('width')).toBe(
      '380',
    )
  })
})

/** 验证逐槽取数四档状态在画布文本与汇总角标中的呈现。 */
describe('逐槽取数四档在墙上各自可辨', () => {
  /** 验证未绑定槽位展示占位符且不显示汇总角标。 */
  it('没配来源那一档显示槽位自己的占位符，画布上不多说一个字', () => {
    const wrapper = render({ meta: { slots: {} } })

    expect(readingText(wrapper)).toBe('--')
    expect(wrapper.find('.dt-twin2d__readout').exists()).toBe(false)
  })

  /** 验证等待态展示占位符并给出等待计数角标。 */
  it('等首帧那一档也是占位符，另外在角上说一句还没来', () => {
    const wrapper = render({
      meta: { slots: { [READING_FIELD]: { state: 'pending' } } },
    })
    const readout = wrapper.get('.dt-twin2d__readout')

    expect(readingText(wrapper)).toBe('--')
    expect(readout.classes()).toContain('dt-twin2d__readout--pending')
    expect(readout.text()).toBe('正在等待 1 个读数')
    expect(readout.attributes('title')).toBeUndefined()
  })

  /** 验证错误态展示异常角标并将错误原因放入帮助提示。 */
  it('取不到那一档变色并把原因收进帮助提示', () => {
    const wrapper = render({
      meta: {
        slots: { [READING_FIELD]: { state: 'error', message: '通道断了' } },
      },
    })
    const readout = wrapper.get('.dt-twin2d__readout')

    expect(readingText(wrapper)).toBe('--')
    expect(readout.classes()).toContain('dt-twin2d__readout--error')
    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain('通道断了')
  })

  /** 验证正常状态渲染读数与单位且无汇总角标。 */
  it('有值那一档画读数与单位，角上一个字都不多', () => {
    const wrapper = render({
      values: { nodeValues: [{ value: 36.5 }] },
      meta: { slots: { [READING_FIELD]: { state: 'ok' } } },
    })

    expect(readingText(wrapper)).toBe('36.5°C')
    expect(wrapper.find('.dt-twin2d__readout').exists()).toBe(false)
  })

  /** 验证错误态不继续展示过期数值。 */
  it('取不到时不把上一帧的值留在墙上', () => {
    const wrapper = render({
      values: { nodeValues: [{ value: 36.5 }] },
      meta: { slots: { [READING_FIELD]: { state: 'error' } } },
    })

    expect(readingText(wrapper)).toBe('--')
  })

  /** 验证未提供槽位元数据时直接渲染读数。 */
  it('没有下发逐槽结论时照常画值，设计态与独立挂载走这条', () => {
    const wrapper = render({ values: { nodeValues: [{ value: 36.5 }] } })

    expect(readingText(wrapper)).toBe('36.5°C')
  })

  /** 验证派生槽位正常展示计算结果。 */
  it('派生槽不进绑定行，却照样把算出来的值画上去', () => {
    const wrapper = render({
      config: { [TWIN_2D_CONFIG_KEY]: DERIVED_SCENE },
      values: { nodeValues: [{ value: 36.5 }] },
      meta: { slots: { [READING_FIELD]: { state: 'ok' } } },
    })

    expect(readingText(wrapper)).toBe('37.5°C')
  })

  /** 验证无效槽键引用显示全局占位符。 */
  it('图元引到一个不存在的槽键时回全局占位符', () => {
    const wrapper = render({ config: { [TWIN_2D_CONFIG_KEY]: DANGLING_SCENE } })

    expect(readingText(wrapper)).toBe('—')
  })
})

/** 验证逐格图元本身的槽位状态视觉反馈。 */
describe('四档不只写在角标上，那一格自己也变', () => {
  /** 验证错误态同时在目标图元与汇总角标体现告警色。 */
  it('取不到时变色的是那一格本身，角标同时还在', () => {
    const wrapper = render({
      meta: {
        slots: { [READING_FIELD]: { state: 'error', message: '通道断了' } },
      },
    })

    expect(readingStyle(wrapper)).toContain('color: var(--state-danger)')
    expect(wrapper.find('.dt-twin2d__readout--error').exists()).toBe(true)
  })

  /** 验证错误原因同步挂载到对应图元的 title 属性。 */
  it('取不到的原因也挂在那一格自己的 title 上', () => {
    const wrapper = render({
      meta: {
        slots: { [READING_FIELD]: { state: 'error', message: '通道断了' } },
      },
    })

    expect(wrapper.get('.t2-node .t2-prim').attributes('title')).toBe(
      '通道断了',
    )
  })

  /** 验证未绑定态与等待态在图元样式和动画上可区分。 */
  it('未配来源与等首帧在那一格上仍然分得开', () => {
    const unbound = render({ meta: { slots: {} } })
    const pending = render({
      meta: { slots: { [READING_FIELD]: { state: 'pending' } } },
    })

    expect(readingText(unbound)).toBe(readingText(pending))
    expect(readingStyle(unbound)).toContain('color: var(--text-disabled)')
    expect(readingStyle(unbound)).not.toContain('opacity: 0.45')
    expect(readingStyle(pending)).toContain('opacity: 0.45')
    expect(readingClasses(pending)).toContain('t2-anim-breathe')
  })

  /** 验证正常态图元不附加状态异常配色。 */
  it('有值那一档那一格不带任何档位色', () => {
    const wrapper = render({
      values: { nodeValues: [{ value: 36.5 }] },
      meta: { slots: { [READING_FIELD]: { state: 'ok' } } },
    })

    expect(readingStyle(wrapper)).not.toContain('var(--text-disabled)')
    expect(readingStyle(wrapper)).not.toContain('var(--state-danger)')
  })

  /** 验证未提供槽位元数据时图元不附加状态着色。 */
  it('没有下发逐槽结论时一格都不上色', () => {
    const wrapper = render({ values: { nodeValues: [{ value: 36.5 }] } })

    expect(readingStyle(wrapper)).not.toContain('var(--text-disabled)')
  })

  /** 验证派生槽位不被误标为未绑定灰态。 */
  it('派生槽算出来的值不被当成未配来源灰掉', () => {
    const wrapper = render({
      config: { [TWIN_2D_CONFIG_KEY]: DERIVED_SCENE },
      values: { nodeValues: [{ value: 36.5 }] },
      meta: { slots: { [READING_FIELD]: { state: 'ok' } } },
    })

    expect(readingStyle(wrapper)).not.toContain('var(--text-disabled)')
  })
})

/** 验证不支持的序列类来源提示信息展示。 */
describe('序列类来源在这块图上取不到数', () => {
  /** 验证历史来源错误提示原样展示。 */
  it('历史来源那一档把原话收进帮助提示', () => {
    const wrapper = render({
      meta: {
        slots: { [READING_FIELD]: { state: 'error', message: SERIES_MESSAGE } },
      },
    })

    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain(
      SERIES_MESSAGE,
    )
  })

  /** 验证台账来源错误提示原样展示。 */
  it('台账来源那一档与历史是同一条分支、同一句话', () => {
    const wrapper = render({
      meta: {
        slots: { [READING_FIELD]: { state: 'error', message: SERIES_MESSAGE } },
      },
    })

    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain(
      SERIES_MESSAGE,
    )
  })
})

/** 验证节点状态与连线绑定失败时的定位提示。 */
describe('状态与连线绑定失败可定位', () => {
  /** 验证节点状态失败说明包含目标节点信息。 */
  it('节点状态失败时说明具体节点', () => {
    const wrapper = render({
      meta: {
        slots: { [STATUS_FIELD]: { state: 'error', message: '状态点离线' } },
      },
    })

    const detail = wrapper.getComponent(DtHelpTip).props('text')
    expect(detail).toContain('一号')
    expect(detail).toContain('状态点离线')
  })

  /** 验证连线活跃绑定失败时停用流动并指明连线。 */
  it('活跃绑定失败时停止流动，并说明具体连线', () => {
    const wrapper = render({
      config: { [TWIN_2D_CONFIG_KEY]: LINKED_SCENE },
      values: { edgeValues: [{ active: true }] },
      meta: {
        slots: {
          [EDGE_ACTIVE_FIELD]: { state: 'error', message: '流量点不存在' },
        },
      },
    })
    const live = wrapper.getComponent(Twin2dStage).props('live') as {
      edges: Record<string, { active: boolean }>
    }

    expect(live.edges.e1?.active).toBe(false)
    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain('a → b')
  })
})

/** 验证实时状态归一化并覆盖静态状态的规则。 */
describe('实时状态归一后覆盖静态状态', () => {
  /**
   * 挂载带静态状态与实时状态绑定值的单节点场景。
   * @param raw 实时状态原始值
   * @param staticStatus 节点静态状态
   */
  function withStatus(raw: unknown, staticStatus: string) {
    return render({
      config: {
        [TWIN_2D_CONFIG_KEY]: {
          ...SCENE,
          nodes: [{ id: 'n1', styleId: 'probe', status: staticStatus }],
        },
      },
      values: { nodeStatus: [{ status: raw }] },
    })
  }

  /** 验证数值状态归一化后覆盖静态状态。 */
  it('数值状态归一成节点渲染状态并盖掉配置里那一档', () => {
    expect(
      withStatus(1, 'alarm').get('.t2-node').attributes('data-status'),
    ).toBe('online')
  })

  /** 验证布尔运行信号归一化为在线或离线状态。 */
  it('布尔运行信号在节点状态槽里归一为在线或离线', () => {
    expect(
      withStatus(true, 'offline').get('.t2-node').attributes('data-status'),
    ).toBe('online')
    expect(
      withStatus(false, 'online').get('.t2-node').attributes('data-status'),
    ).toBe('offline')
  })

  /** 验证英文告警词归一化为告警状态。 */
  it('现场发的词也认，告警那一组落到待机档', () => {
    expect(
      withStatus('Warning', 'online').get('.t2-node').attributes('data-status'),
    ).toBe('warning')
  })

  /** 验证无法识别的实时值保留静态状态。 */
  it('认不出的值不把配置里配好的状态洗掉', () => {
    expect(
      withStatus('乱码', 'alarm').get('.t2-node').attributes('data-status'),
    ).toBe('alarm')
  })

  /** 验证未绑定状态点位时沿用静态状态。 */
  it('一个状态点位都没绑时整图沿用配置里的状态', () => {
    const wrapper = render({
      config: {
        [TWIN_2D_CONFIG_KEY]: {
          ...SCENE,
          nodes: [{ id: 'n1', styleId: 'probe', status: 'offline' }],
        },
      },
    })

    expect(wrapper.get('.t2-node').attributes('data-status')).toBe('offline')
  })
})

/** 验证连线绑定值归一化并传递给舞台。 */
describe('连线取值归一后交给舞台', () => {
  /**
   * 读取双节点场景中第一条连线的实时状态。
   * @param values 绑定槽位值映射
   */
  function edgeState(values: Record<string, unknown>): unknown {
    const wrapper = render({
      config: { [TWIN_2D_CONFIG_KEY]: LINKED_SCENE },
      values,
    })
    const live = wrapper.getComponent(Twin2dStage).props('live')
    return (live as { edges: Record<string, unknown> }).edges['e1']
  }

  /** 验证活跃词表与流向词表各自独立解析。 */
  it('真假词表与流向词表各归各的', () => {
    expect(
      edgeState({ edgeValues: [{ active: 'ON', direction: -3 }] }),
    ).toMatchObject({ active: true, reversed: true })
  })

  /** 验证无法识别的活跃值默认回落为活跃。 */
  it('认不出的活跃值回落成活跃，不把一条好线画成灰的', () => {
    expect(edgeState({ edgeValues: [{ active: '说不好' }] })).toMatchObject({
      active: true,
    })
  })

  /** 验证连线数值格式化后作为标签传入，未绑定时不生成记录。 */
  it('标签读数格式化后进连线标签，没绑就留空', () => {
    expect(edgeState({ edgeValues: [{ value: 12.34 }] })).toMatchObject({
      label: '12.3',
    })
    expect(edgeState({})).toBeUndefined()
  })
})

/** 验证节点点击联动事件上抛与冒泡控制。 */
describe('联动上抛与冒泡', () => {
  /** 验证点击节点上抛节点标识。 */
  it('点节点上抛的是节点 id，不是显示名', async () => {
    const wrapper = render()

    await wrapper.get('.t2-node').trigger('click')

    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'select', value: 'n1' }],
    ])
  })

  /** 验证点击空白区域不触发联动事件。 */
  it('点在没有节点的地方一个事件都不发', async () => {
    const wrapper = render()

    await wrapper.get('.dt-twin2d').trigger('click')

    expect(wrapper.emitted('interaction')).toBeUndefined()
  })

  /** 验证启用联动时阻止节点点击事件继续冒泡。 */
  it('配了联动规则才吞冒泡', async () => {
    const spy = vi.fn()
    document.body.addEventListener('click', spy)
    const wrapper = render({ meta: { interactive: true }, attach: true })

    await wrapper.get('.t2-node').trigger('click')

    expect(spy).not.toHaveBeenCalled()
    wrapper.unmount()
    document.body.removeEventListener('click', spy)
  })

  /** 验证未启用联动时保留原生点击冒泡行为。 */
  it('没配联动规则时照旧让点击冒上去', async () => {
    const spy = vi.fn()
    document.body.addEventListener('click', spy)
    const wrapper = render({ attach: true })

    await wrapper.get('.t2-node').trigger('click')

    expect(spy).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    document.body.removeEventListener('click', spy)
  })
})

/** 验证空场景文档的兜底提示。 */
describe('空文档', () => {
  /** 验证无节点场景显示非空提示文案。 */
  it('一个节点都没画时给一句话而不是一片空白', () => {
    const wrapper = render({ config: {} })

    expect(wrapper.get('.t2-stage__empty').text()).not.toBe('')
    expect(wrapper.findAll('.t2-node')).toHaveLength(0)
  })
})
