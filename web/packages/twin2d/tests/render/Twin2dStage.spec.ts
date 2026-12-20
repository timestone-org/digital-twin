/**
 * @fileoverview 校验舞台组件的五档缩放适配、零尺寸隐藏保护、容器尺寸监听与卸载、图层顺序、底图与图案、空态、精灵宿主单实例接管、节点连线传递及原型键安全性。
 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { twin2dValues } from '../../src/bindingValues'
import { normalizeTwin2dConfig } from '../../src/normalize'
import Twin2dNodeBox from '../../src/render/Twin2dNodeBox.vue'
import Twin2dStage from '../../src/render/Twin2dStage.vue'
import type { Twin2dEdgeState } from '../../src/edgeView'
import type { Twin2dSlotValues } from '../../src/expr'
import type { Twin2dFitMode, Twin2dStatus } from '../../src/kinds'
import type { Twin2dSlotRead } from '../../src/paintText'
import type { Twin2dConfig, Twin2dNode } from '../../src/types'

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const CANVAS = { width: 400, height: 200 } // 测试用非方形画布尺寸

// 测试用基础节点样式
const NODE_STYLE = {
  id: 'ns',
  name: '方块',
  size: { w: 100, h: 60 },
  defaultStatus: 'online',
  prims: [{ id: 'frame', kind: 'box', size: { w: 100, h: 60 } }],
  ports: [
    { id: 'r', at: { kind: 'perim', t: 0.375 }, side: 'right' },
    { id: 'l', at: { kind: 'perim', t: 0.875 }, side: 'left' },
  ],
}

// 测试用基础连线样式
const EDGE_STYLE = {
  id: 'es',
  name: '单线',
  route: 'straight',
  strokes: [{ id: 'core', width: 2, color: 'currentColor' }],
  flow: { enabled: true, dash: [10, 10], durationMs: 800 },
}

// 测试用节点列表
const NODES = [
  { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
  { id: 'b', styleId: 'ns', x: 260, y: 0, w: 100, h: 60 },
]

// 测试用连线定义
const EDGE = {
  id: 'e1',
  styleId: 'es',
  from: { nodeId: 'a', portId: 'r' },
  to: { nodeId: 'b', portId: 'l' },
}

// 测试用默认舞台视图配置
const VIEW = {
  fitMode: 'contain' as Twin2dFitMode,
  fitPadding: 4,
  animateFlow: false,
  flowSpeed: 1,
}

/** 舞台文档配置覆盖项。 */
interface Overrides {
  canvas?: Record<string, unknown>
  nodes?: readonly unknown[]
  styles?: readonly unknown[]
  edges?: readonly unknown[]
  edgeStyles?: readonly unknown[]
  marks?: readonly unknown[]
}

/** 舞台实时数据与解析回调集合。 */
interface Live {
  status?: Readonly<Record<string, Twin2dStatus | null>>
  slots?: Readonly<Record<string, Twin2dSlotValues>>
  readSlot?: (nodeId: string, key: string) => Twin2dSlotRead | null
  edges?: Readonly<Record<string, Twin2dEdgeState>>
  resolveIcon?: (assetRef: string) => string
  resolveImage?: (assetRef: string) => string
}

/** 舞台挂载附加选项。 */
interface Extra {
  view?: Partial<typeof VIEW>
  live?: Live
  containerSize?: { w: number; h: number } | null
}

/**
 * 构造归一化后的舞台测试配置文档。
 * @param over 配置覆盖项
 */
function docOf(over: Overrides): Twin2dConfig {
  return normalizeTwin2dConfig({
    canvas: { ...CANVAS, ...over.canvas },
    styles: over.styles ?? [NODE_STYLE],
    edgeStyles: over.edgeStyles ?? [EDGE_STYLE],
    nodes: over.nodes ?? NODES,
    edges: over.edges ?? [],
    marks: over.marks ?? [],
  })
}

/**
 * 挂载舞台组件并返回包装器。
 * @param over 配置覆盖项
 * @param extra 视图与实时属性选项
 */
function render(over: Overrides = {}, extra: Extra = {}) {
  const doc = docOf(over)
  return mount(Twin2dStage, {
    props: {
      canvas: doc.canvas,
      nodes: doc.nodes,
      edges: doc.edges,
      marks: doc.marks,
      nodeStyles: doc.styles,
      edgeStyles: doc.edgeStyles,
      view: { ...VIEW, ...extra.view },
      live: extra.live ?? {},
      containerSize: extra.containerSize ?? null,
    },
  })
}

/** 舞台挂载包装器类型。 */
type Wrapper = ReturnType<typeof render>

const BOX = { w: 800, h: 800 } // 测试用显式容器尺寸

const MEASURED = { w: 800, h: 800 } // 模拟排版盒测量尺寸

/**
 * 为宿主元素注入模拟排版盒尺寸属性。
 * @param host 宿主元素
 * @param box 模拟宽高尺寸
 */
function stubLayoutBox(host: Element, box: { w: number; h: number }): void {
  Object.defineProperty(host, 'offsetWidth', {
    value: box.w,
    configurable: true,
  })
  Object.defineProperty(host, 'offsetHeight', {
    value: box.h,
    configurable: true,
  })
}

// 空操作 ResizeObserver 实例夹具
const IDLE_OBSERVER: ResizeObserver = {
  observe: () => undefined,
  unobserve: () => undefined,
  disconnect: () => undefined,
}

/**
 * 读取视口容器的内联样式字符串。
 * @param wrapper 舞台挂载包装器
 */
function viewportStyle(wrapper: Wrapper): string {
  return wrapper.get('.t2-stage__viewport').attributes('style') ?? ''
}

/**
 * 读取指定图层的内联样式字符串。
 * @param wrapper 舞台挂载包装器
 * @param layer 图层标识
 */
function layerStyle(wrapper: Wrapper, layer: string): string {
  return wrapper.get(`[data-layer="${layer}"]`).attributes('style') ?? ''
}

/**
 * 统计舞台内挂载的图标精灵宿主数量。
 * @param wrapper 舞台挂载包装器
 */
function spriteCount(wrapper: Wrapper): number {
  return wrapper.findAll('.twin2d-icon-sprite').length
}

/**
 * 按文档顺序提取指定标注层内的标注标识列表。
 * @param wrapper 舞台挂载包装器
 * @param layer 图层标识
 */
function markIds(wrapper: Wrapper, layer: string): string[] {
  return wrapper
    .findAll(`[data-layer="${layer}"] [data-test="mark"]`)
    .map((node) => node.attributes('data-id') ?? '')
}

/** 验证舞台五种缩放适配模式的变换计算与留白规则。 */
describe('缩放五档', () => {
  /** 验证 contain 模式等比缩放、留白并居中。 */
  it('contain 取两轴较小者并按 fitPadding 留白，居中摆', () => {
    const wrapper = render({}, { containerSize: BOX })

    expect(viewportStyle(wrapper)).toContain(
      'transform: translate(16px, 208px) scale(1.92, 1.92)',
    )
  })

  /** 验证 width 模式铺满宽度并顶端对齐。 */
  it('width 填满横轴、顶端对齐', () => {
    const wrapper = render(
      {},
      { view: { fitMode: 'width' }, containerSize: BOX },
    )

    expect(viewportStyle(wrapper)).toContain(
      'transform: translate(0px, 0px) scale(2, 2)',
    )
  })

  /** 验证 height 模式铺满高度并左侧对齐。 */
  it('height 填满竖轴、左对齐', () => {
    const wrapper = render(
      {},
      { view: { fitMode: 'height' }, containerSize: BOX },
    )

    expect(viewportStyle(wrapper)).toContain(
      'transform: translate(0px, 0px) scale(4, 4)',
    )
  })

  /** 验证 stretch 模式独立缩放宽高两轴。 */
  it('stretch 两轴各自缩放', () => {
    const wrapper = render(
      {},
      { view: { fitMode: 'stretch' }, containerSize: BOX },
    )

    expect(viewportStyle(wrapper)).toContain(
      'transform: translate(0px, 0px) scale(2, 4)',
    )
  })

  /** 验证 none 模式保持原始尺寸并居中显示。 */
  it('none 保持原尺寸并在容器中居中', () => {
    const wrapper = render(
      {},
      { view: { fitMode: 'none' }, containerSize: BOX },
    )

    expect(viewportStyle(wrapper)).toContain(
      'transform: translate(200px, 300px) scale(1, 1)',
    )
  })

  /** 验证 fitPadding 仅在 contain 模式下生效。 */
  it('fitPadding 只作用在 contain 上', () => {
    const wrapper = render(
      {},
      { view: { fitMode: 'width', fitPadding: 20 }, containerSize: BOX },
    )

    expect(viewportStyle(wrapper)).toContain('scale(2, 2)')
  })

  /** 验证视口容器始终保留画布原始宽高。 */
  it('缩放层恒带画布的宽高', () => {
    const style = viewportStyle(render({}, { containerSize: BOX }))

    expect(style).toContain('width: 400px')
    expect(style).toContain('height: 200px')
  })
})

/** 验证容器尺寸未知或为零时视口隐藏且不输出 transform。 */
describe('量不出容器尺寸的那一帧', () => {
  /** 验证仅传入必填属性时组件可正常挂载并隐藏视口。 */
  it('只给必填 props 也渲染得出来', () => {
    const doc = normalizeTwin2dConfig({ canvas: CANVAS, nodes: [] })
    const wrapper = mount(Twin2dStage, {
      props: {
        canvas: doc.canvas,
        nodes: doc.nodes,
        edges: doc.edges,
        marks: doc.marks,
        nodeStyles: doc.styles,
        edgeStyles: doc.edgeStyles,
      },
    })

    expect(wrapper.get('.t2-stage__viewport').attributes('style')).toBe(
      'width: 400px; height: 200px; visibility: hidden;',
    )
  })

  /** 验证未获得容器尺寸时不输出 transform 并隐藏视口。 */
  it('不产 transform，只给宽高并藏起来', () => {
    const style = viewportStyle(render())

    expect(style).not.toContain('transform')
    expect(style).toContain('visibility: hidden')
    expect(style).toContain('width: 400px')
  })

  /** 验证容器任一维度为零时隐藏视口。 */
  it('容器某一轴为 0 时同样只藏起来', () => {
    const style = viewportStyle(render({}, { containerSize: { w: 0, h: 300 } }))

    expect(style).not.toContain('transform')
    expect(style).toContain('visibility: hidden')
  })
})

/** 验证舞台通过 ResizeObserver 监听容器尺寸变化并在卸载时清理。 */
describe('自己量容器', () => {
  /** 验证容器尺寸变化回调会触发重新计算视口变换。 */
  it('容器尺寸变了就重新贴合', async () => {
    const callbacks: ResizeObserverCallback[] = []
    /** 模拟 ResizeObserver 实现。 */
    class Fake implements ResizeObserver {
      /**
       * 保存尺寸变化回调函数。
       * @param callback 尺寸变化回调
       */
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback)
      }
      /** 开始观察目标元素。 */
      observe(): void {}
      /** 停止观察目标元素。 */
      unobserve(): void {}
      /** 断开全部观察目标。 */
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', Fake)
    const wrapper = render()
    const host = wrapper.get('.t2-stage').element
    stubLayoutBox(host, MEASURED)

    callbacks[0]?.([], IDLE_OBSERVER)
    await nextTick()

    expect(viewportStyle(wrapper)).toContain(
      'transform: translate(16px, 208px) scale(1.92, 1.92)',
    )
  })

  /** 验证组件卸载时调用观察者断开方法。 */
  it('卸载时把观察者断开', () => {
    const stops: string[] = []
    /** 用于记录断开调用的模拟观察者。 */
    class Fake implements ResizeObserver {
      /** 开始观察目标元素。 */
      observe(): void {}
      /** 停止观察目标元素。 */
      unobserve(): void {}
      /** 记录断开调用。 */
      disconnect(): void {
        stops.push('off')
      }
    }
    vi.stubGlobal('ResizeObserver', Fake)
    const wrapper = render()

    wrapper.unmount()

    expect(stops).toEqual(['off'])
  })
})

/** 验证舞台六层 DOM 渲染顺序与上下标注层分离。 */
describe('层序', () => {
  /** 验证视口子节点自下而上按固定六层顺序排列。 */
  it('自下而上是 底图 → 图案 → 下层标注 → 连线 → 节点 → 上层标注', () => {
    const wrapper = render({}, { containerSize: BOX })

    const layers = [...wrapper.get('.t2-stage__viewport').element.children]

    expect(layers.map((el) => el.getAttribute('data-layer'))).toEqual([
      'background',
      'pattern',
      'marks-below',
      'edges',
      'nodes',
      'marks-above',
    ])
  })

  /** 验证标注按层级字段分配到上下两个标注层。 */
  it('标注按 zOrder 分进上下两层，各自真画出形状来', () => {
    const marks = [
      { id: 'm1', kind: 'rect', zOrder: 'below' },
      { id: 'm2', kind: 'text', text: '标题', zOrder: 'above' },
    ]

    const wrapper = render({ marks })

    expect(markIds(wrapper, 'marks-below')).toEqual(['m1'])
    expect(markIds(wrapper, 'marks-above')).toEqual(['m2'])
  })

  /** 验证无标注时上下两层均为空。 */
  it('两层标注都空时一条形状都不画', () => {
    const wrapper = render()

    expect(markIds(wrapper, 'marks-below')).toEqual([])
    expect(markIds(wrapper, 'marks-above')).toEqual([])
  })

  /** 验证标注层 viewBox 与画布尺寸一致。 */
  it('两层标注按画布尺寸取 viewBox', () => {
    const marks = [{ id: 'm1', kind: 'rect', zOrder: 'below' }]

    const wrapper = render({ marks })

    expect(
      wrapper.get('[data-layer="marks-below"]').attributes('viewBox'),
    ).toBe('0 0 400 200')
  })
})

/** 验证底图层的资源解析、CSS 渐变透传与安全过滤。 */
describe('底图', () => {
  /** 验证资源引用通过图片解析函数输出带铺法配置的背景变量。 */
  it('素材引用经图片那条解析槽落进 url() 并带上铺法', () => {
    const wrapper = render(
      { canvas: { background: 'asset:7f3a', backgroundFit: 'contain' } },
      { live: { resolveImage: (ref) => `/oss/${ref}` } },
    )

    expect(layerStyle(wrapper, 'background')).toContain(
      '--t2-bg: url("/oss/asset:7f3a") center center / contain no-repeat',
    )
  })

  /** 验证未注入图片解析函数时不输出底图背景变量。 */
  it('未注入解析槽时素材引用一层都不画', () => {
    const wrapper = render({ canvas: { background: 'asset:7f3a' } })

    expect(layerStyle(wrapper, 'background')).toBe('')
  })

  /** 验证合法 CSS 渐变背景简写原样输出。 */
  it('CSS background 简写原样用', () => {
    const wrapper = render({
      canvas: { background: 'linear-gradient(180deg, #04121f, #071a2c)' },
    })

    expect(layerStyle(wrapper, 'background')).toContain(
      '--t2-bg: linear-gradient(',
    )
  })

  /** 验证直接书写的 url() 背景值会被安全过滤丢弃。 */
  it('自己写的 url() 被消毒挡掉', () => {
    const wrapper = render({
      canvas: { background: 'url(https://evil.example/x.png)' },
    })

    expect(layerStyle(wrapper, 'background')).toBe('')
  })
})

/** 验证舞台图案底的各类图案样式与默认色回退。 */
describe('图案底', () => {
  /** 验证斜织图案输出双角度重复线性渐变。 */
  it('斜织是两层角度对称的等距斜线', () => {
    const wrapper = render({
      canvas: { pattern: 'weave', patternGap: 26, patternWidth: 1 },
    })

    const style = layerStyle(wrapper, 'pattern')
    expect(style).toContain('--t2-pattern: repeating-linear-gradient(45deg')
    expect(style).toContain('repeating-linear-gradient(-45deg')
    expect(style).toContain('transparent 0 26px')
  })

  /** 验证平行线图案仅输出单层重复线性渐变。 */
  it('平行线只出一层', () => {
    const style = layerStyle(
      render({ canvas: { pattern: 'lines' } }),
      'pattern',
    )

    expect(style).toContain('--t2-pattern: repeating-linear-gradient(0deg')
    expect(style).not.toContain('-45deg')
  })

  /** 验证点阵图案输出径向渐变并设置背景平铺尺寸。 */
  it('点阵靠 background-size 按格铺', () => {
    const wrapper = render({ canvas: { pattern: 'dots', patternGap: 18 } })

    const style = layerStyle(wrapper, 'pattern')
    expect(style).toContain('--t2-pattern: radial-gradient(')
    expect(style).toContain('background-size: 18px 18px')
  })

  /** 验证未指定图案色时使用默认回退表达式。 */
  it('没给图案色时用兜底表达式', () => {
    const style = layerStyle(
      render({ canvas: { pattern: 'lines' } }),
      'pattern',
    )

    expect(style).toContain('color-mix(in srgb, var(--accent-primary) 5%')
  })

  /** 验证图案设为 none 时不输出样式声明。 */
  it('none 一档一条声明都不产', () => {
    expect(layerStyle(render({ canvas: { pattern: 'none' } }), 'pattern')).toBe(
      '',
    )
  })
})

/** 验证舞台在无节点与无标注时的空态显示逻辑。 */
describe('空态', () => {
  /** 验证节点与标注均为空时显示空态提示文案。 */
  it('一个节点、一条标注都没有时出那一行字', () => {
    const wrapper = render({ nodes: [], edges: [] })

    expect(wrapper.get('.t2-stage__empty').text()).toBe(
      '这张 2D 孪生还没有画任何节点',
    )
  })

  /** 验证存在节点时不显示空态提示。 */
  it('有节点时不出空态', () => {
    expect(render().find('.t2-stage__empty').exists()).toBe(false)
  })

  /** 验证仅存在标注时不显示空态提示。 */
  it('只有标注时不算空', () => {
    const marks = [{ id: 'm1', kind: 'rect', zOrder: 'above' }]

    const wrapper = render({ nodes: [], edges: [], marks })

    expect(wrapper.find('.t2-stage__empty').exists()).toBe(false)
  })
})

/** 验证图标精灵宿主在同文档中的单实例挂载与接管行为。 */
describe('sprite 宿主', () => {
  /** 验证精灵宿主挂载在舞台根元素内部。 */
  it('挂在舞台根上', () => {
    const wrapper = render()

    expect(
      wrapper.get('.t2-stage').element.querySelector('.twin2d-icon-sprite'),
    ).not.toBeNull()
  })

  /** 验证同一文档内多个舞台仅挂载一份精灵宿主。 */
  it('同一个 DOM 文档里只挂一次', () => {
    const first = render()
    const second = render()

    expect(spriteCount(first)).toBe(1)
    expect(spriteCount(second)).toBe(0)
  })

  /** 验证持有者卸载后其他已挂载舞台会接管精灵宿主。 */
  it('拥有者卸载后已挂载的下一个舞台立即接手', async () => {
    const first = render()
    const second = render()

    expect(spriteCount(first)).toBe(1)
    expect(spriteCount(second)).toBe(0)

    first.unmount()
    await nextTick()

    expect(spriteCount(second)).toBe(1)
  })
})

/** 验证节点层的渲染过滤、运行态分发与渐变前缀隔离。 */
describe('节点层', () => {
  /** 验证每个节点对应一个节点渲染组件实例。 */
  it('每个节点一个节点件，样式按 styleId 取', () => {
    const boxes = render().findAllComponents(Twin2dNodeBox)

    expect(boxes).toHaveLength(2)
    expect((boxes[0]?.props('node') as Twin2dNode).id).toBe('a')
  })

  /** 验证引用不存在样式的节点会被跳过不渲染。 */
  it('样式悬空的节点不画', () => {
    const nodes = [NODES[0], { id: 'c', styleId: 'gone', x: 0, y: 0 }]

    const boxes = render({ nodes }).findAllComponents(Twin2dNodeBox)

    expect(boxes).toHaveLength(1)
  })

  /** 验证运行时状态覆盖按节点标识准确传递。 */
  it('状态覆盖按节点 id 喂到对应节点', () => {
    const live: Live = { status: { b: 'alarm' } }

    const boxes = render({}, { live }).findAllComponents(Twin2dNodeBox)

    expect(boxes[0]?.props('status')).toBeNull()
    expect(boxes[1]?.props('status')).toBe('alarm')
  })

  /** 验证运行时槽位映射按节点标识准确传递。 */
  it('读数按节点 id 喂到对应节点', () => {
    const live: Live = { slots: { a: new Map([['temp', 60]]) } }

    const boxes = render({}, { live }).findAllComponents(Twin2dNodeBox)

    expect(
      (boxes[0]?.props('slotValues') as Twin2dSlotValues).get('temp'),
    ).toBe(60)
    expect((boxes[1]?.props('slotValues') as Twin2dSlotValues).size).toBe(0)
  })

  /** 验证槽位读取回调自动绑定对应节点标识。 */
  it('取数槽带上节点 id 再往下递', () => {
    const seen: string[] = []
    const live: Live = {
      readSlot: (nodeId, key) => {
        seen.push(`${nodeId}/${key}`)
        return null
      },
    }
    const boxes = render({}, { live }).findAllComponents(Twin2dNodeBox)
    const read = boxes[0]?.props('readSlot') as (
      key: string,
    ) => Twin2dSlotRead | null

    read('temp')

    expect(seen).toEqual(['a/temp'])
  })

  /** 验证节点实例前缀包含舞台标识与节点标识。 */
  it('实例前缀带舞台唯一标识与节点 id，同页两张图的局部渐变 id 不会撞', () => {
    const boxes = render().findAllComponents(Twin2dNodeBox)
    const firstPrefix = boxes[0]?.props('idPrefix')
    const secondPrefix = boxes[1]?.props('idPrefix')

    expect(firstPrefix).toEqual(expect.stringMatching(/-a$/))
    expect(secondPrefix).toEqual(expect.stringMatching(/-b$/))
    expect(firstPrefix).not.toBe('a')
    expect(secondPrefix).not.toBe('b')
  })
})

/** 验证连线层的挂载与动画、状态、尺寸参数透传。 */
describe('连线层', () => {
  /** 验证配置的连线在连线层中渲染。 */
  it('连线画在连线层里', () => {
    const wrapper = render({ edges: [EDGE] })

    expect(wrapper.findAll('[data-test="edge"]')).toHaveLength(1)
  })

  /** 验证流动动画开关与倍率透传给连线层。 */
  it('流动动画的总闸与倍率递给连线层', () => {
    const wrapper = render(
      { edges: [EDGE] },
      { view: { animateFlow: true, flowSpeed: 2 } },
    )

    expect(wrapper.get('[data-test="edge"]').attributes('style')).toContain(
      '--t2-anim-dur: 400ms',
    )
  })

  /** 验证连线运行时状态按连线标识传递。 */
  it('连线运行态按连线 id 喂', () => {
    const live: Live = {
      edges: { e1: { active: false, reversed: false, label: '' } },
    }

    const wrapper = render({ edges: [EDGE] }, { live })

    expect(wrapper.get('[data-test="edge"]').attributes('style')).toContain(
      'opacity',
    )
  })

  /** 验证连线层 viewBox 与画布尺寸一致。 */
  it('连线层按画布尺寸出 viewBox', () => {
    const wrapper = render({ edges: [EDGE] })

    expect(wrapper.get('.t2-edges').attributes('viewBox')).toBe('0 0 400 200')
  })
})

/** 验证节点标识与原型属性同名时的安全渲染与读数绑定。 */
describe('实体 id 撞上原型链上的名字', () => {
  const SLOT_STYLE = {
    id: 'ns-slot',
    name: '带读数的方块',
    size: { w: 100, h: 60 },
    defaultStatus: 'online',
    slots: [{ key: 'temp', label: '温度' }],
    prims: [
      {
        id: 'frame',
        kind: 'box',
        size: { w: 100, h: 60 },
        children: [
          {
            id: 'val',
            kind: 'txt',
            src: { kind: 'slot', slot: 'temp' },
            when: { kind: 'has', slots: ['temp'], mode: 'any' },
          },
        ],
      },
    ],
  }
  const PROTO_NODE = [
    { id: 'constructor', styleId: 'ns-slot', x: 0, y: 0, w: 100, h: 60 },
  ]

  /** 验证名为 constructor 的无读数节点可正常渲染。 */
  it('叫 constructor 的节点一个读数都没绑时照常画，不从原型链上拿到函数', () => {
    const over: Overrides = { styles: [SLOT_STYLE], nodes: PROTO_NODE }
    const values = twin2dValues(docOf(over), {})

    const wrapper = render(over, {
      containerSize: BOX,
      live: { slots: values.slots, readSlot: values.readSlot },
    })

    expect(wrapper.findAllComponents(Twin2dNodeBox)).toHaveLength(1)
    expect(wrapper.text()).not.toContain('60')
  })

  /** 验证名为 constructor 的节点绑定读数后正常展示数值。 */
  it('绑上读数之后照常画出它自己那一份', () => {
    const over: Overrides = { styles: [SLOT_STYLE], nodes: PROTO_NODE }
    const values = twin2dValues(docOf(over), { nodeValues: [{ value: 60 }] })

    const wrapper = render(over, {
      containerSize: BOX,
      live: { slots: values.slots, readSlot: values.readSlot },
    })

    expect(wrapper.findAllComponents(Twin2dNodeBox)).toHaveLength(1)
    expect(wrapper.text()).toContain('60')
  })
})
