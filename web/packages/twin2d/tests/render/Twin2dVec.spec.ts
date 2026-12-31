/**
 * @fileoverview 校验矢量图元渲染组件的几何元素映射、填充与多遍描边层序、局部渐变标识隔离以及根 SVG 尺寸、拉伸、样式与隐藏行为。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { paintVec } from '../../src/paintVec'
import Twin2dVec from '../../src/render/Twin2dVec.vue'
import type { DOMWrapper } from '@vue/test-utils'

import type { Twin2dPaintCtx } from '../../src/paintCommon'
import type { Twin2dNode } from '../../src/types'
import type {
  Twin2dGradient,
  Twin2dPaint,
  Twin2dShape,
  Twin2dStrokePass,
  Twin2dVecPrim,
} from '../../src/typesPrim'

// 测试用基础节点对象
const NODE: Twin2dNode = {
  id: 'n1',
  styleId: 's1',
  x: 0,
  y: 0,
  w: 300,
  h: 120,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '储罐',
  labelPos: 'bottom',
  status: '',
  accent: '',
  badge: '',
  badgeColor: '',
  badgeShape: 'round',
  tags: {},
  slots: [],
  layers: [],
  patch: {},
  ports: [],
}

const CTX: Twin2dPaintCtx = { node: NODE, boxW: 200, boxH: 100, idPrefix: 'a1' } // 测试用非方形盒绘制上下文

// 测试用基础矢量图元配置
const BASE: Twin2dVecPrim = {
  id: 'outline',
  kind: 'vec',
  at: { kind: 'flow' },
  size: { w: 40, h: 40 },
  minWidth: null,
  maxWidth: null,
  z: 3,
  opacity: 0.5,
  hidden: false,
  when: null,
  anim: null,
  transition: null,
  rotate: 0,
  scale: 1,
  transformOrigin: '50% 50%',
  pointerEvents: 'none',
  keepUpright: false,
  coord: 'px',
  shape: { kind: 'rect', x: 1, y: 2, w: 3, h: 4, rx: 0 },
  fill: { kind: 'color', color: 'var(--t2-accent)' },
  strokes: [],
  gradients: [],
  stretch: false,
}

/**
 * 构造测试用描边配置。
 * @param id 描边标识
 * @param width 描边宽度
 * @param color 描边颜色
 */
function stroke(id: string, width: number, color: string): Twin2dStrokePass {
  return {
    id,
    width,
    color,
    dash: [],
    cap: 'butt',
    join: 'miter',
    opacity: 1,
    nonScaling: false,
  }
}

// 测试用线性渐变定义
const LINEAR: Twin2dGradient = {
  kind: 'linear',
  id: 'g1',
  x1: 0,
  y1: 0,
  x2: 1,
  y2: 1,
  stops: [
    { id: 'st1', color: 'var(--surface-panel)', at: 0 },
    { id: 'st2', color: 'var(--surface-raised)', at: 1 },
  ],
}

// 测试用径向渐变定义
const RADIAL: Twin2dGradient = {
  kind: 'radial',
  id: 'g2',
  cx: 0.5,
  cy: 0.5,
  r: 0.5,
  fx: 0.5,
  fy: 0.5,
  stops: [{ id: 'st3', color: 'var(--t2-accent)', at: 0.25 }],
}

/**
 * 挂载矢量图元组件。
 * @param patch 矢量图元覆盖项
 * @param ctx 绘制上下文
 */
function render(patch: Partial<Twin2dVecPrim>, ctx: Twin2dPaintCtx = CTX) {
  return mount(Twin2dVec, { props: { prim: { ...BASE, ...patch }, ctx } })
}

/** 矢量图元挂载包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 获取除渐变定义外的实际绘制几何元素。
 * @param wrapper 组件挂载包装器
 */
function drawn(wrapper: Wrapper): DOMWrapper<Element>[] {
  return wrapper.findAll('path, rect, ellipse, line, polygon, polyline')
}

/**
 * 提取所有已绘制几何元素的标签名列表。
 * @param wrapper 组件挂载包装器
 */
function tags(wrapper: Wrapper): string[] {
  return drawn(wrapper).map((item) => item.element.tagName)
}

/** 验证五类矢量几何配置各自渲染为对应的 SVG 元素。 */
describe('五种几何各落对的元素', () => {
  const cases: readonly (readonly [string, Twin2dShape, string])[] = [
    ['path', { kind: 'path', d: 'M0 0 L10 10' }, 'path'],
    ['rect', { kind: 'rect', x: 1, y: 2, w: 3, h: 4, rx: 1 }, 'rect'],
    ['ellipse', { kind: 'ellipse', cx: 5, cy: 5, rx: 4, ry: 2 }, 'ellipse'],
    ['line', { kind: 'line', x1: 0, y1: 0, x2: 8, y2: 8 }, 'line'],
    [
      'poly（闭合）',
      {
        kind: 'poly',
        points: [[0, 0] as const, [4, 0] as const],
        closed: true,
      },
      'polygon',
    ],
    [
      'poly（开口）',
      {
        kind: 'poly',
        points: [[0, 0] as const, [4, 0] as const],
        closed: false,
      },
      'polyline',
    ],
  ]

  /** 验证指定几何配置输出预期的 SVG 标签名。 */
  it.each(cases)('%s 渲成 <%s>', (_name, shape, tag) => {
    expect(tags(render({ shape }))).toEqual([tag])
  })

  /** 验证几何元素属性直接来源于 svgShapeAttrs。 */
  it('几何属性来自 svgShapeAttrs，组件不自己算一遍', () => {
    const shape: Twin2dShape = { kind: 'ellipse', cx: 5, cy: 5, rx: 4, ry: 2 }

    const [element] = drawn(render({ shape }))

    expect(element?.attributes('cx')).toBe('5')
    expect(element?.attributes('ry')).toBe('2')
  })

  /** 验证归一化坐标系路径输出缩放变换并保留路径与填充属性。 */
  it('unit 档的 path 带 scale()，且不被上色属性顶掉', () => {
    const wrapper = render({
      coord: 'unit',
      shape: { kind: 'path', d: 'M0 0 L1 1' },
    })

    const [element] = drawn(wrapper)
    expect(element?.attributes('transform')).toBe('scale(200, 100)')
    expect(element?.attributes('d')).toBe('M0 0 L1 1')
    expect(element?.attributes('fill')).toBe('var(--t2-accent)')
  })
})

/** 验证填充层与多遍描边层的元素数量及叠放顺序。 */
describe('填充与多遍描边', () => {
  /** 验证填充层位于底层且各描边层按声明顺序叠放。 */
  it('填充一层在下，描边按文档序叠在上面', () => {
    const wrapper = render({
      strokes: [
        stroke('base', 6, 'var(--surface-panel)'),
        stroke('core', 2, 'var(--t2-accent)'),
      ],
    })

    const widths = drawn(wrapper).map((item) => item.attributes('stroke-width'))
    expect(widths).toEqual([undefined, '6', '2'])
  })

  /** 验证所有描边层显式设置 fill 为 none。 */
  it('每一遍描边都摘掉填充', () => {
    const wrapper = render({ strokes: [stroke('core', 2, 'var(--t2-accent)')] })

    expect(drawn(wrapper)[1]?.attributes('fill')).toBe('none')
  })

  /** 验证无填充配置时不渲染填充元素。 */
  it('fill 为 none 时不产填充层', () => {
    const fill: Twin2dPaint = { kind: 'none' }

    const wrapper = render({ fill, strokes: [stroke('core', 2, 'red')] })

    expect(drawn(wrapper)).toHaveLength(1)
  })

  /** 验证无描边配置时仅渲染填充元素。 */
  it('一遍描边都没有时只画填充那一层', () => {
    expect(drawn(render({}))).toHaveLength(1)
  })
})

/** 验证局部渐变定义、色标输出、标识前缀隔离与缺省回退。 */
describe('局部渐变', () => {
  /**
   * 提取 defs 节点下各渐变元素的 id 属性。
   * @param wrapper 组件挂载包装器
   */
  function gradientIds(wrapper: Wrapper): (string | undefined)[] {
    return wrapper.findAll('defs > *').map((item) => item.attributes('id'))
  }

  /** 验证线性与径向渐变渲染为对应的 SVG 渐变元素。 */
  it('两档各落对的元素', () => {
    const wrapper = render({ gradients: [LINEAR, RADIAL] })

    const defs = wrapper.findAll('defs > *')
    expect(defs.map((item) => item.element.tagName)).toEqual([
      'linearGradient',
      'radialGradient',
    ])
  })

  /** 验证渐变色标按序输出为 stop 元素。 */
  it('色标逐条落成 <stop>', () => {
    const wrapper = render({ gradients: [LINEAR] })

    const stops = wrapper.findAll('stop')
    expect(stops).toHaveLength(2)
    expect(stops[1]?.attributes('offset')).toBe('1')
    expect(stops[1]?.attributes('stop-color')).toBe('var(--surface-raised)')
  })

  /** 验证渐变标识与填充引用同时包含实例前缀与图元前缀。 */
  it('id 带实例与图元前缀，填充引的就是这个 id', () => {
    const wrapper = render({
      gradients: [LINEAR],
      fill: { kind: 'gradient', id: 'g1' },
    })

    expect(gradientIds(wrapper)).toEqual(['t2g-a1-outline-g1'])
    expect(drawn(wrapper)[0]?.attributes('fill')).toBe(
      'url(#t2g-a1-outline-g1)',
    )
  })

  /** 验证不同实例挂载相同矢量图元时生成不冲突的渐变标识。 */
  it('同一份图元挂两次，两个实例的渐变 id 不撞', () => {
    const props = {
      gradients: [LINEAR],
      fill: { kind: 'gradient' as const, id: 'g1' },
    }

    const first = render(props, { ...CTX, idPrefix: 'a1' })
    const second = render(props, { ...CTX, idPrefix: 'b2' })

    expect(gradientIds(first)).toEqual(['t2g-a1-outline-g1'])
    expect(gradientIds(second)).toEqual(['t2g-b2-outline-g1'])
    expect(drawn(second)[0]?.attributes('fill')).toBe('url(#t2g-b2-outline-g1)')
  })

  /** 验证引用不存在的渐变标识时回退为无填充。 */
  it('引不到的渐变退回不上色', () => {
    const wrapper = render({ fill: { kind: 'gradient', id: 'ghost' } })

    expect(drawn(wrapper)[0]?.attributes('fill')).toBe('none')
  })

  /** 验证无渐变定义时不渲染 defs 元素。 */
  it('一个渐变都没有时不产 <defs>', () => {
    expect(render({}).find('defs').exists()).toBe(false)
  })
})

/** 验证根 svg 元素的 viewBox、拉伸模式、样式来源、无障碍与隐藏行为。 */
describe('根 <svg>', () => {
  /** 验证根 svg 的 viewBox 与当前盒尺寸一致。 */
  it('viewBox 与本次的盒尺寸同源', () => {
    expect(render({}).attributes('viewBox')).toBe('0 0 200 100')
  })

  /** 验证盒尺寸为零时 viewBox 回退为最小正尺寸。 */
  it('盒尺寸为 0 时兜到 1，不产 viewBox="0 0 0 0"', () => {
    const wrapper = render({}, { ...CTX, boxW: 0, boxH: 0 })

    expect(wrapper.attributes('viewBox')).toBe('0 0 1 1')
  })

  /** 验证启用拉伸时输出 preserveAspectRatio 为 none。 */
  it('stretch 落 preserveAspectRatio="none"', () => {
    expect(render({ stretch: true }).attributes('preserveAspectRatio')).toBe(
      'none',
    )
  })

  /** 验证关闭拉伸时不输出 preserveAspectRatio 属性。 */
  it('不 stretch 时不产 preserveAspectRatio', () => {
    expect(render({}).attributes('preserveAspectRatio')).toBeUndefined()
  })

  /** 验证根 svg 内联样式包含 paintVec 返回的全部声明。 */
  it('每一条内联样式都来自 paintVec', () => {
    const style = render({}).attributes('style') ?? ''

    for (const [key, value] of Object.entries(paintVec(BASE, CTX).style)) {
      expect(style).toContain(`${key}: ${value}`)
    }
  })

  /** 验证关键帧动画类名与周期变量来自 paintVec 输出。 */
  it('keyframes 那一档的类名也来自 paintVec', () => {
    const wrapper = render({ anim: { kind: 'pulse', durationMs: 900 } })

    expect(wrapper.classes()).toContain('t2-anim-pulse')
    expect(wrapper.attributes('style')).toContain('--t2-anim-dur: 900ms')
  })

  /** 验证根 svg 设置隐藏与不可聚焦的无障碍属性。 */
  it('对辅助技术隐藏，也不吃焦点', () => {
    const wrapper = render({})

    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.attributes('focusable')).toBe('false')
  })

  /** 验证隐藏标志为真时不渲染根 svg 元素。 */
  it('hidden 的图元整枝不渲染', () => {
    expect(render({ hidden: true }).find('svg').exists()).toBe(false)
  })
})
