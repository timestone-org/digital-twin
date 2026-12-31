/**
 * @fileoverview 校验连线层的多遍描边、端点标记、流动动画合成、非活跃态、反向路径、标签与底板、引脚符号、异常连线过滤与画布接缝行为。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { normalizeTwin2dConfig } from '../../src/normalize'
import Twin2dEdgeLayer from '../../src/render/Twin2dEdgeLayer.vue'
import type { Twin2dEdgeState } from '../../src/edgeView'

// 测试用端口引脚符号定义
const PIN = {
  shape: { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
  strokes: [{ id: 'pin-0', width: 3, color: 'currentColor' }],
  length: 12,
}

// 测试用基础节点样式
const NODE_STYLE = {
  id: 'ns',
  name: '方块',
  size: { w: 100, h: 60 },
  ports: [
    { id: 'r', at: { kind: 'perim', t: 0.375 }, side: 'right' },
    { id: 'l', at: { kind: 'perim', t: 0.875 }, side: 'left', marker: PIN },
  ],
}

// 测试用基础连线样式
const EDGE_STYLE = {
  id: 'es',
  name: '双线',
  accent: '--edge-hot',
  route: 'straight',
  cornerRadius: 0,
  strokes: [
    { id: 'base', width: 6, color: 'var(--surface-base)' },
    { id: 'core', width: 2, color: 'currentColor', dash: [4, 4] },
  ],
  endMarker: { kind: 'arrow' },
  flow: { enabled: true, dash: [10, 10], durationMs: 800 },
  label: { font: { size: 14 } },
}

// 测试用源与目标节点列表
const NODES = [
  { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
  { id: 'b', styleId: 'ns', x: 400, y: 0, w: 100, h: 60 },
]

// 测试用基础连线定义
const EDGE = {
  id: 'e1',
  styleId: 'es',
  from: { nodeId: 'a', t: 0.375 },
  to: { nodeId: 'b', t: 0.875 },
}

/** 渲染配置覆盖项。 */
interface Overrides {
  edges?: readonly unknown[]
  edgeStyles?: readonly unknown[]
  styles?: readonly unknown[]
  nodes?: readonly unknown[]
}

/** 渲染运行时属性覆盖项。 */
interface Runtime {
  states?: Record<string, Twin2dEdgeState>
  animateFlow?: boolean
  flowSpeed?: number
}

/**
 * 归一化测试配置并挂载连线层组件。
 * @param over 配置覆盖项
 * @param runtime 运行时属性覆盖项
 */
function render(over: Overrides = {}, runtime: Runtime = {}) {
  const doc = normalizeTwin2dConfig({
    canvas: { width: 800, height: 400 },
    styles: [NODE_STYLE],
    edgeStyles: [EDGE_STYLE],
    nodes: NODES,
    edges: [EDGE],
    ...over,
  })
  return mount(Twin2dEdgeLayer, {
    props: {
      edges: doc.edges,
      edgeStyles: doc.edgeStyles,
      nodes: doc.nodes,
      nodeStyles: doc.styles,
      width: doc.canvas.width,
      height: doc.canvas.height,
      ...runtime,
    },
  })
}

/** 连线层挂载包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 获取渲染结果中的全部描边路径元素。
 * @param wrapper 连线层挂载包装器
 */
function strokes(wrapper: Wrapper) {
  return wrapper.findAll('[data-test="edge-stroke"]')
}

/**
 * 读取连线分组元素的内联样式字符串。
 * @param wrapper 连线层挂载包装器
 */
function edgeStyleAttr(wrapper: Wrapper): string {
  return wrapper.get('[data-test="edge"]').attributes('style') ?? ''
}

/**
 * 读取指定端点标记的顶点坐标字符串。
 * @param wrapper 连线层挂载包装器
 * @param id 端点标记标识
 */
function markerPoints(wrapper: Wrapper, id: string): string {
  return (
    wrapper
      .get(`[data-test="edge-marker"][data-id="${id}"]`)
      .attributes('points') ?? ''
  )
}

/**
 * 从标记顶点坐标串中提取尖端坐标。
 * @param points 顶点坐标字符串
 */
function tipOf(points: string): string {
  return points.split(' ')[0] ?? ''
}

/**
 * 渲染带标签底板的连线并返回底板元素。
 * @param patch 标签底板或字体覆盖项
 */
function labelBoxOf(patch: Record<string, unknown>) {
  const { font, ...box } = patch
  return render({
    edges: [{ ...EDGE, label: '母线' }],
    edgeStyles: [
      {
        ...EDGE_STYLE,
        label: {
          font: font ?? { size: 14 },
          box: {
            fill: 'var(--surface-base)',
            radius: 'pill',
            pad: [2, 6, 2, 6],
            border: { width: 1, color: 'var(--border-base)' },
            ...box,
          },
        },
      },
    ],
  }).get('[data-test="edge-label-box"]')
}

/**
 * 构造仅覆盖连线样式字段的配置对象。
 * @param patch 样式覆盖项
 */
function withStyle(patch: Record<string, unknown>): Overrides {
  return { edgeStyles: [{ ...EDGE_STYLE, ...patch }] }
}

/**
 * 构造仅覆盖连线实例字段的配置对象。
 * @param patch 连线覆盖项
 */
function withEdge(patch: Record<string, unknown>): Overrides {
  return { edges: [{ ...EDGE, ...patch }] }
}

/** 验证连线多遍描边的元素数量、层序、路径属性与边色变量。 */
describe('多遍描边', () => {
  /** 验证每条描边配置按顺序生成对应宽度的路径元素。 */
  it('一遍描边一个 path，文档序即从下往上', () => {
    const paths = strokes(render())

    expect(paths).toHaveLength(2)
    expect(paths[0]?.attributes('stroke-width')).toBe('6')
    expect(paths[1]?.attributes('stroke-width')).toBe('2')
  })

  /** 验证所有描边路径共享相同路径数据并禁用填充。 */
  it('每一遍都贴同一条 path 的 d，且恒带 fill="none"', () => {
    const paths = strokes(render())

    expect(paths[0]?.attributes('d')).toBe('M100,30 L400,30')
    expect(paths[1]?.attributes('d')).toBe('M100,30 L400,30')
    expect(paths[0]?.attributes('fill')).toBe('none')
  })

  /** 验证连线分组设置包含回退链的强调色 CSS 变量。 */
  it('边色三级兜底链落在组上的 --t2-accent，描边靠 currentColor 取它', () => {
    expect(edgeStyleAttr(render())).toContain(
      '--t2-accent: var(--edge-hot, var(--accent-primary))',
    )
  })
})

/** 验证连线起止端点箭头的数量、方向、填充与描边规则。 */
describe('端点标记', () => {
  /** 验证默认仅渲染末端箭头且尖端位于终点。 */
  it('缺省只画末端箭头，尖端落在终点上', () => {
    const wrapper = render()

    expect(wrapper.findAll('[data-test="edge-marker"]')).toHaveLength(1)
    expect(tipOf(markerPoints(wrapper, 'end'))).toBe('400,30')
  })

  /** 验证起点箭头朝向连线外侧。 */
  it('起点的箭头朝外，不跟末端指向同一头', () => {
    const wrapper = render(withStyle({ startMarker: { kind: 'arrow' } }))

    expect(tipOf(markerPoints(wrapper, 'start'))).toBe('100,30')
    expect(tipOf(markerPoints(wrapper, 'end'))).toBe('400,30')
  })

  /** 验证实心箭头使用 currentColor 填充和默认透明度。 */
  it('实心箭头用边色填充，透明度是 0.82 而不是 1', () => {
    const marker = render().get('[data-test="edge-marker"][data-id="end"]')

    expect(marker.attributes('fill')).toBe('currentColor')
    expect(marker.attributes('opacity')).toBe('0.82')
  })

  /** 验证空心箭头描边宽度与顶层描边一致。 */
  it('空心箭头的线宽跟随最上面那一遍描边', () => {
    const wrapper = render(
      withStyle({ endMarker: { kind: 'arrow', filled: false } }),
    )
    const marker = wrapper.get('[data-test="edge-marker"][data-id="end"]')

    expect(marker.attributes('fill')).toBe('none')
    expect(marker.attributes('stroke')).toBe('currentColor')
    expect(marker.attributes('stroke-width')).toBe('2')
  })

  /** 验证端点标记设为 none 时不输出标记元素。 */
  it('marker 是 none 的那一档一个元素都不产', () => {
    const wrapper = render(withStyle({ endMarker: { kind: 'none' } }))

    expect(wrapper.findAll('[data-test="edge-marker"]')).toHaveLength(0)
  })
})

/** 验证连线流动动画开关、周期倍率与虚线偏移终点计算。 */
describe('流动动画的合成', () => {
  /** 验证开启总闸后仅最顶层描边挂载流动动画类名。 */
  it('总闸开着时最上面那一遍挂 twin2d.scss 的流动类，底下那一遍不挂', () => {
    const paths = strokes(render({}, { animateFlow: true }))

    expect(paths[0]?.classes()).not.toContain('t2-anim-dash')
    expect(paths[1]?.classes()).toContain('t2-anim-dash')
  })

  /** 验证流动周期按基准时长除以倍率计算并输出虚线数组。 */
  it('时长 = 基准时长 ÷ 倍率，dash 由 flow 给', () => {
    const wrapper = render({}, { animateFlow: true, flowSpeed: 2 })

    expect(edgeStyleAttr(wrapper)).toContain('--t2-anim-dur: 400ms')
    expect(strokes(wrapper)[1]?.attributes('stroke-dasharray')).toBe('10 10')
  })

  /** 验证流动倍率超限时被安全夹取。 */
  it('倍率越界按上下限夹取，不算出 0 或负的时长', () => {
    const wrapper = render({}, { animateFlow: true, flowSpeed: 99 })

    expect(edgeStyleAttr(wrapper)).toContain('--t2-anim-dur: 160ms')
  })

  /** 验证流动虚线偏移终点等于虚线序列总长的负值。 */
  it('dashoffset 终点是 dash 求和的负值，不写死 -20', () => {
    const wrapper = render(
      withStyle({ flow: { enabled: true, dash: [12, 4], durationMs: 800 } }),
      { animateFlow: true },
    )

    expect(edgeStyleAttr(wrapper)).toContain('--t2-dash-end: -16px')
  })

  /** 验证奇数项虚线序列的偏移终点取序列和两倍的负值。 */
  it('奇数段的 dash 终点翻一倍：SVG 自己把序列翻了一倍', () => {
    const wrapper = render(
      withStyle({ flow: { enabled: true, dash: [6], durationMs: 800 } }),
      { animateFlow: true },
    )

    expect(edgeStyleAttr(wrapper)).toContain('--t2-dash-end: -12px')
  })

  /** 验证关闭全局动画开关时禁用流动动画。 */
  it('animateFlow=false 时 flow.enabled=true 也不动', () => {
    const wrapper = render({}, { animateFlow: false })

    expect(strokes(wrapper)[1]?.classes()).not.toContain('t2-anim-dash')
    expect(edgeStyleAttr(wrapper)).not.toContain('--t2-anim-dur')
  })

  /** 验证样式禁用流动时全局开关开启也不触发动画。 */
  it('样式里没开流动时总闸开着也不动', () => {
    const wrapper = render(
      withStyle({ flow: { enabled: false, dash: [10, 10], durationMs: 800 } }),
      { animateFlow: true },
    )

    expect(strokes(wrapper)[1]?.classes()).not.toContain('t2-anim-dash')
  })
})

/** 验证非活跃状态连线的透明度、虚线、动画与颜色覆盖行为。 */
describe('非活跃档', () => {
  const OFF: Record<string, Twin2dEdgeState> = {
    e1: { active: false, reversed: false, label: '' },
  }

  /** 验证非活跃连线保持渲染并降低整体透明度。 */
  it('照常渲染，只是整组压透明度', () => {
    const wrapper = render({}, { states: OFF })

    expect(strokes(wrapper)).toHaveLength(2)
    expect(edgeStyleAttr(wrapper)).toContain('opacity: 0.5')
  })

  /** 验证非活跃连线在开启 dashOff 时取消虚线样式。 */
  it('dashOff 把虚线拉直成实线', () => {
    const wrapper = render({}, { states: OFF })

    expect(strokes(wrapper)[1]?.attributes('stroke-dasharray')).toBeUndefined()
  })

  /** 验证非活跃连线在全局动画开启时仍不播放流动效果。 */
  it('非活跃的边即使总闸开着也不动', () => {
    const wrapper = render({}, { states: OFF, animateFlow: true })

    expect(strokes(wrapper)[1]?.classes()).not.toContain('t2-anim-dash')
  })

  /** 验证配置非活跃颜色时覆盖连线描边色。 */
  it('inactive.color 非空时整条改色', () => {
    const wrapper = render(
      withStyle({ inactive: { opacity: 0.4, color: 'var(--text-muted)' } }),
      { states: OFF },
    )

    expect(strokes(wrapper)[0]?.attributes('stroke')).toBe('var(--text-muted)')
  })
})

/** 验证反向运行态连线的箭头方向与拐点反转。 */
describe('反向渲染', () => {
  const REVERSED: Record<string, Twin2dEdgeState> = {
    e1: { active: true, reversed: true, label: '' },
  }

  /** 验证反向连线的末端箭头指向原起点。 */
  it('反向的边箭头调头', () => {
    const wrapper = render({}, { states: REVERSED })

    expect(tipOf(markerPoints(wrapper, 'end'))).toBe('100,30')
  })

  /** 验证反向连线会反转拐点顺序以保持路径连续。 */
  it('带拐点时拐点整体反序，路径不自交', () => {
    const waypoints = [
      { x: 200, y: 200 },
      { x: 300, y: 300 },
    ]
    const forward = render(withEdge({ waypoints }))
    const backward = render(withEdge({ waypoints }), { states: REVERSED })

    expect(strokes(forward)[0]?.attributes('d')).toBe(
      'M100,30 L200,200 L300,300 L400,30',
    )
    expect(strokes(backward)[0]?.attributes('d')).toBe(
      'M400,30 L300,300 L200,200 L100,30',
    )
  })
})

/** 验证连线标签的定位、文本优先级、字体样式与底板渲染。 */
describe('标签', () => {
  /** 验证标签位于路径指定比例位置。 */
  it('落在 edgePath 给出的沿路径锚点上', () => {
    const wrapper = render(withEdge({ label: '母线 A', labelAt: 0.25 }))
    const label = wrapper.get('[data-test="edge-label"]')

    expect(label.text()).toBe('母线 A')
    expect(label.attributes('x')).toBe('175')
    expect(label.attributes('y')).toBe('30')
  })

  /** 验证运行时绑定标签文本优先于静态标签文本。 */
  it('绑定值上的标签盖过字面量', () => {
    const wrapper = render(withEdge({ label: '母线 A' }), {
      states: { e1: { active: true, reversed: false, label: '42.5 t/h' } },
    })

    expect(wrapper.get('[data-test="edge-label"]').text()).toBe('42.5 t/h')
  })

  /** 验证 SVG 标签字体颜色通过 fill 属性生效。 */
  it('字体走 fill 上色，不是 color', () => {
    const wrapper = render({
      edges: [{ ...EDGE, label: '母线' }],
      edgeStyles: [
        {
          ...EDGE_STYLE,
          label: { font: { size: 14, color: 'var(--text-base)' } },
        },
      ],
    })
    const style = wrapper.get('[data-test="edge-label"]').attributes('style')

    expect(style).toContain('fill: var(--text-base)')
    expect(style).toContain('font-size: 14px')
  })

  /** 验证空标签时不渲染文本与底板元素。 */
  it('没有文字时标签与底板一个元素都不产', () => {
    const wrapper = render()

    expect(wrapper.find('[data-test="edge-label"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="edge-label-box"]').exists()).toBe(false)
  })

  /** 验证配置底板样式时按比例绘制圆角背景矩形。 */
  it('配了 box 才画底板，药丸档的 rx 是半高', () => {
    const wrapper = render({
      edges: [{ ...EDGE, label: '母线' }],
      edgeStyles: [
        {
          ...EDGE_STYLE,
          label: {
            font: { size: 14 },
            box: {
              fill: 'var(--surface-base)',
              radius: 'pill',
              pad: [2, 6, 2, 6],
              border: { width: 1, color: 'var(--border-base)' },
            },
          },
        },
      ],
    })
    const box = wrapper.get('[data-test="edge-label-box"]')

    expect(box.attributes('height')).toBe('20.8')
    expect(box.attributes('rx')).toBe('10.4')
    expect(box.attributes('fill')).toBe('var(--surface-base)')
    expect(box.attributes('stroke-width')).toBe('1')
  })
})

/** 验证端口引脚符号的绘制、缩放、线宽与连线端点偏移。 */
describe('引脚符号', () => {
  /** 验证仅对配置 marker 的端口绘制并按长度缩放几何。 */
  it('只给配了 marker 的端口画，几何按 length 见方放大', () => {
    const pins = render().findAll('[data-test="pin"]')

    expect(pins).toHaveLength(2)
    expect(pins[0]?.attributes('transform')).toBe('translate(0 30) rotate(180)')
    expect(pins[0]?.get('line').attributes('x2')).toBe('12')
  })

  /** 验证引脚符号描边线宽不随长度缩放。 */
  it('线宽是设计像素，不跟着 length 一起放大', () => {
    const pin = render().findAll('[data-test="pin"]')[0]

    expect(pin?.get('line').attributes('stroke-width')).toBe('3')
  })

  /** 验证连接带引脚端口的连线从引脚外端起止。 */
  it('连线从引脚外端起画', () => {
    const wrapper = render(
      withEdge({
        from: { nodeId: 'a', portId: 'r' },
        to: { nodeId: 'b', portId: 'l' },
      }),
    )

    expect(strokes(wrapper)[0]?.attributes('d')).toBe('M100,30 L388,30')
  })

  /** 验证引用不存在端口时端点回退至节点边框方向。 */
  it('端口寻不到时这一端退回朝向对方中心', () => {
    const wrapper = render(
      withEdge({
        from: { nodeId: 'a', portId: 'r' },
        to: { nodeId: 'b', portId: 'zzz' },
      }),
    )

    expect(strokes(wrapper)[0]?.attributes('d')).toBe('M100,30 L400,30')
  })
})

/** 验证缺失样式或节点引用的连线会被跳过而不渲染。 */
describe('挂不上的连线', () => {
  /** 验证连线样式不存在时不渲染该连线。 */
  it('样式寻不到时整条不画，不画一条到 (0,0) 的斜线', () => {
    const wrapper = render(withEdge({ styleId: 'nope' }))

    expect(wrapper.findAll('[data-test="edge"]')).toHaveLength(0)
  })

  /** 验证端点节点不在节点列表中时不渲染该连线。 */
  it('节点不在这一层的名单里时整条不画', () => {
    const doc = normalizeTwin2dConfig({
      canvas: { width: 800, height: 400 },
      styles: [NODE_STYLE],
      edgeStyles: [EDGE_STYLE],
      nodes: NODES,
      edges: [EDGE],
    })
    const wrapper = mount(Twin2dEdgeLayer, {
      props: {
        edges: doc.edges,
        edgeStyles: doc.edgeStyles,
        nodes: doc.nodes.filter((node) => node.id === 'a'),
        nodeStyles: doc.styles,
        width: 800,
        height: 400,
      },
    })

    expect(wrapper.findAll('[data-test="edge"]')).toHaveLength(0)
  })

  /** 验证端点节点样式不存在时不渲染该连线。 */
  it('节点样式寻不到时整条不画', () => {
    const wrapper = render({
      nodes: [{ id: 'a', styleId: 'gone', x: 0, y: 0 }, NODES[1]],
    })

    expect(wrapper.findAll('[data-test="edge"]')).toHaveLength(0)
  })
})

/** 验证连线标签字体、底板、路由、描边与引脚的可选分支配置。 */
describe('样式里那些各有分支的档位', () => {
  /** 验证标签字体各项配置按需输出到内联样式中。 */
  it('字体五键缺席的一项不产声明，给了就逐项落下来', () => {
    const wrapper = render({
      edges: [{ ...EDGE, label: '母线' }],
      edgeStyles: [
        {
          ...EDGE_STYLE,
          label: {
            font: {
              family: 'var(--font-digit)',
              size: 16,
              weight: 600,
              letterSpacing: 0.4,
            },
          },
        },
      ],
    })
    const style = wrapper.get('[data-test="edge-label"]').attributes('style')

    expect(style).toContain('font-family: var(--font-digit)')
    expect(style).toContain('font-weight: 600')
    expect(style).toContain('letter-spacing: 0.4px')
  })

  /** 验证标签底板支持单一圆角与四角数组取左上角圆角。 */
  it('底板圆角给一个数就直用，四角分别给时取左上那一个', () => {
    const one = labelBoxOf({ radius: 6 })
    const four = labelBoxOf({ radius: [3, 9, 9, 9] })

    expect(one.attributes('rx')).toBe('6')
    expect(four.attributes('rx')).toBe('3')
  })

  /** 验证底板边框宽度为零时不输出描边属性。 */
  it('底板的边框是 none 或零宽时不产描边属性', () => {
    const box = labelBoxOf({ border: { width: 0, color: 'var(--x)' } })

    expect(box.attributes('stroke-width')).toBeUndefined()
    expect(box.attributes('stroke')).toBeUndefined()
  })

  /** 验证未指定字号时底板高度按默认字号计算。 */
  it('字号缺省 12：底板高度按它算', () => {
    const box = labelBoxOf({ font: {} })

    expect(box.attributes('height')).toBe('18.4')
  })

  /** 验证中文标签底板宽度足以容纳全角字符。 */
  it('中文标签的底板按一个字一个字号宽估', () => {
    const box = labelBoxOf({ font: { size: 12 }, pad: [0, 0, 0, 0] })

    expect(Number(box.attributes('width'))).toBeGreaterThanOrEqual(24)
  })

  /** 验证未指定字号时标签文字使用与底板一致的默认字号。 */
  it('样式没给字号时文字也按缺省 12px 写，与底板同一个字号', () => {
    const wrapper = render({
      edges: [{ ...EDGE, label: '母线' }],
      edgeStyles: [{ ...EDGE_STYLE, label: { font: {} } }],
    })

    expect(
      wrapper.get('[data-test="edge-label"]').attributes('style'),
    ).toContain('font-size: 12px')
  })

  /** 验证实例级走线方式覆盖样式级配置且自动模式回退为正交走线。 */
  it('连线上写死的走线档盖过样式，两边都跟随时收底到正交', () => {
    const own = render(withEdge({ route: 'bezier' }))
    const auto = render({
      edges: [EDGE],
      edgeStyles: [{ ...EDGE_STYLE, route: 'auto' }],
    })

    expect(strokes(own)[0]?.attributes('d')).toContain('C')
    expect(strokes(auto)[0]?.attributes('d')).toBe('M100,30 L400,30')
  })

  /** 验证单遍描边样式开启流动时直接在该描边上应用动画类。 */
  it('单遍大 width 的母线：流动就加在那一遍上', () => {
    const wrapper = render(
      withStyle({ strokes: [{ id: 'bus', width: 10, color: 'currentColor' }] }),
      { animateFlow: true },
    )
    const paths = strokes(wrapper)

    expect(paths).toHaveLength(1)
    expect(paths[0]?.classes()).toContain('t2-anim-dash')
  })

  /** 验证关闭 dashOff 时非活跃连线保留虚线样式。 */
  it('dashOff 关掉时非活跃的边照旧是虚线', () => {
    const wrapper = render(
      withStyle({ inactive: { opacity: 0.5, dashOff: false } }),
      { states: { e1: { active: false, reversed: false, label: '' } } },
    )

    expect(strokes(wrapper)[1]?.attributes('stroke-dasharray')).toBe('4 4')
  })

  /** 验证非法流动倍率值回退为默认倍率。 */
  it('倍率取不到数时按缺省 1 算，不出 NaN 的时长', () => {
    const wrapper = render({}, { animateFlow: true, flowSpeed: Number.NaN })

    expect(edgeStyleAttr(wrapper)).toContain('--t2-anim-dur: 800ms')
  })

  /** 验证无描边配置时空心箭头线宽回退为默认值。 */
  it('一遍描边都没有时空心箭头的线宽退到 1', () => {
    const doc = normalizeTwin2dConfig({
      canvas: { width: 800, height: 400 },
      styles: [NODE_STYLE],
      edgeStyles: [
        { ...EDGE_STYLE, endMarker: { kind: 'arrow', filled: false } },
      ],
      nodes: NODES,
      edges: [EDGE],
    })
    const wrapper = mount(Twin2dEdgeLayer, {
      props: {
        edges: doc.edges,
        edgeStyles: doc.edgeStyles.map((one) => ({ ...one, strokes: [] })),
        nodes: doc.nodes,
        nodeStyles: doc.styles,
        width: 800,
        height: 400,
      },
    })

    expect(
      wrapper
        .get('[data-test="edge-marker"][data-id="end"]')
        .attributes('stroke-width'),
    ).toBe('1')
  })

  /** 验证带填充的引脚符号先渲染填充层再渲染描边层。 */
  it('引脚有填充时填充层排在描边下面', () => {
    const wrapper = render({
      styles: [
        {
          ...NODE_STYLE,
          ports: [
            {
              id: 'l',
              at: { kind: 'perim', t: 0.875 },
              side: 'left',
              marker: {
                ...PIN,
                shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1 },
                fill: { kind: 'color', color: 'var(--surface-base)' },
              },
            },
          ],
        },
      ],
    })
    const pin = wrapper.findAll('[data-test="pin"]')[0]
    const parts = pin === undefined ? [] : pin.findAll('rect')

    expect(parts).toHaveLength(2)
    expect(parts[0]?.attributes('fill')).toBe('var(--surface-base)')
    expect(parts[1]?.attributes('stroke-width')).toBe('3')
  })
})

/** 验证节点旋转后的连线端点坐标计算。 */
describe('转过的节点', () => {
  /** 验证节点旋转后周长端点随节点旋转同步更新。 */
  it('周长参数落在节点自己的盒上，转 90° 后端点跟着符号转', () => {
    const wrapper = render({
      nodes: [{ ...NODES[0], rotate: 90 }, NODES[1]],
    })

    expect(strokes(wrapper)[0]?.attributes('d')).toBe('M50,80 L400,30')
  })
})

/** 验证连线层 SVG 画布尺寸与无障碍属性。 */
describe('舞台接缝', () => {
  /** 验证画布 viewBox 与尺寸一致并对读屏隐藏。 */
  it('viewBox 按画布尺寸出，整层对读屏隐藏', () => {
    const svg = render().get('svg')

    expect(svg.attributes('viewBox')).toBe('0 0 800 400')
    expect(svg.attributes('aria-hidden')).toBe('true')
  })

  /** 验证画布尺寸为零时 viewBox 回退为最小正尺寸。 */
  it('画布尺寸为 0 时兜到 1，不出 viewBox="0 0 0 0"', () => {
    const wrapper = mount(Twin2dEdgeLayer, {
      props: {
        edges: [],
        edgeStyles: [],
        nodes: [],
        nodeStyles: [],
        width: 0,
        height: 0,
      },
    })

    expect(wrapper.get('svg').attributes('viewBox')).toBe('0 0 1 1')
  })
})

/** 验证正交连线从两端端口外侧引出并避开目标设备盒。 */
it('默认正交线从两端的右端口向外引出，避开终点设备', () => {
  const wrapper = render({
    edges: [
      {
        ...EDGE,
        route: 'orthogonal',
        from: { nodeId: 'a', portId: 'r' },
        to: { nodeId: 'b', portId: 'r' },
      },
    ],
  })
  const path = wrapper.get('[data-test="edge-stroke"]').attributes('d') ?? ''
  const steps = path.split(' ')
  const beforeEnd = steps.at(-2)?.replace(/^[ML]/, '').split(',') ?? []
  expect(steps[0]).toBe('M100,30')
  expect(steps.at(-1)).toBe('L500,30')
  expect(Number(beforeEnd[0])).toBeGreaterThan(500)
  expect(Number(beforeEnd[1])).toBe(30)
})

/** 验证连线标识与原型方法同名时不会受状态映射原型链影响。 */
it('连线 id 与 Object.prototype 键同名时保持默认活跃与流动，不被原型方法污染', () => {
  const wrapper = render(
    {
      edges: [
        { ...EDGE, id: 'toString' },
        { ...EDGE, id: 'constructor' },
      ],
    },
    { animateFlow: true, states: {} },
  )
  const groups = wrapper.findAll('[data-test="edge"]')
  expect(groups).toHaveLength(2)
  for (const group of groups) {
    expect(group.attributes('opacity')).toBeUndefined()
  }
  expect(wrapper.findAll('.t2-anim-dash')).toHaveLength(2)
})
