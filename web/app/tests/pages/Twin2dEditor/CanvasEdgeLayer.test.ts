/** @fileoverview CanvasEdgeLayer 组件的连线渲染、命中带与双击插点契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Pt, Twin2dConfig, Twin2dWaypoint } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import CanvasEdgeLayer from '@/pages/Twin2dEditor/components/CanvasEdgeLayer.vue'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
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

// 含单条连线的基础测试文档
const DOC: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 400, grid: 20 },
  styles: [NODE_STYLE],
  edgeStyles: [EDGE_STYLE],
  nodes: [
    { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
    { id: 'b', styleId: 'ns', x: 400, y: 0, w: 100, h: 60 },
  ],
  edges: [
    {
      id: 'e1',
      styleId: 'es',
      from: { nodeId: 'a', t: 0.375 },
      to: { nodeId: 'b', t: 0.875 },
    },
  ],
})

/**
 * 将客户端坐标直接作为设计坐标返回。
 * @param at 客户端指针坐标
 */
function identity(at: Twin2dClientPoint): Pt {
  return { x: at.clientX, y: at.clientY }
}

/** 挂载连线层组件的可选参数。 */
interface Options {
  selectedIds?: readonly string[]
  scale?: number
  toDesign?: (at: Twin2dClientPoint) => Pt | null
}

/**
 * 构造连线层组件的完整 props。
 * @param options 需要覆盖的字段
 */
function propsOf(options: Options = {}) {
  return {
    canvas: DOC.canvas,
    edges: DOC.edges,
    edgeStyles: DOC.edgeStyles,
    nodes: DOC.nodes,
    nodeStyles: DOC.styles,
    selectedIds: options.selectedIds ?? [],
    snap: { ...TWIN_2D_DEFAULT_SNAP, grid: 20, guides: false },
    scale: options.scale ?? 1,
    toDesign: options.toDesign ?? identity,
  }
}

/**
 * 挂载连线层组件。
 * @param options 需要覆盖的 props 选项
 */
function mountLayer(options: Options = {}) {
  return mount(CanvasEdgeLayer, { props: propsOf(options) })
}

/** 连线层组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountLayer>

/**
 * 在命中带上派发可冒泡的指针事件。
 * @param wrapper 组件挂载包装器
 * @param type 事件类型名称
 * @param at 事件坐标
 */
function fire(wrapper: Wrapper, type: string, at: Pt): void {
  wrapper.get('[data-test="edge-hit"]').element.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      clientX: at.x,
      clientY: at.y,
    }),
  )
}

/**
 * 读取命中带的描边宽度数值。
 * @param wrapper 组件挂载包装器
 */
function widthOf(wrapper: Wrapper): number {
  const raw = wrapper.get('[data-test="edge-hit"]').attributes('stroke-width')
  return Number(raw ?? '0')
}

/** 验证可见连线与命中带的渲染、层序及选中状态。 */
describe('可见线与命中带', () => {
  /** 验证可见连线由底层渲染组件正常输出。 */
  it('可见的线由包里的渲染件出，四个 props 一个不漏', () => {
    const wrapper = mountLayer()
    const edge = wrapper.get('[data-test="edge"]')

    expect(edge.attributes('data-id')).toBe('e1')
    expect(wrapper.get('[data-test="edge-stroke"]').attributes('d')).toBe(
      'M100,30 L400,30',
    )
  })

  /** 验证命中带与可见连线使用相同的路径数据。 */
  it('命中带与可见线同一条 path', () => {
    const wrapper = mountLayer()

    expect(wrapper.get('[data-test="edge-hit"]').attributes('d')).toBe(
      wrapper.get('[data-test="edge-stroke"]').attributes('d'),
    )
  })

  /** 验证命中带渲染在可见连线下方。 */
  it('命中带排在可见线前面，也就是画在它下面', () => {
    const wrapper = mountLayer()
    const layer = wrapper.get('[data-test="edge-layer"]').element
    const order = [...layer.querySelectorAll('svg')].map((svg) =>
      svg.classList.contains('dt-edges__hits') ? 'hits' : 'edges',
    )

    expect(order).toEqual(['hits', 'edges'])
  })

  /** 验证命中带宽度按缩放倍率反比缩放以保持恒定屏幕宽度。 */
  it('命中带按屏幕像素恒宽：倍率翻倍，设计像素宽度减半', () => {
    const wide = widthOf(mountLayer({ scale: 1 }))
    const zoomed = widthOf(mountLayer({ scale: 2 }))

    expect(zoomed).toBeCloseTo(wide / 2)
    expect(wide).toBeGreaterThan(2)
  })

  /** 验证缩放倍率为零时命中带宽度仍为有限值。 */
  it('倍率是零时不产出无穷大的宽度', () => {
    expect(Number.isFinite(widthOf(mountLayer({ scale: 0 })))).toBe(true)
  })

  /** 验证仅选中连线渲染外圈光晕。 */
  it('只有选中的那条线底下多一圈光晕', () => {
    expect(mountLayer().find('[data-test="edge-halo"]').exists()).toBe(false)
    expect(
      mountLayer({ selectedIds: ['e1'] })
        .get('[data-test="edge-halo"]')
        .attributes('data-id'),
    ).toBe('e1')
  })
})

/** 验证命中带的选中与双击插点交互契约。 */
describe('命中带上的两下', () => {
  /** 验证主键按下抛出连线标识且阻止向上冒泡。 */
  it('按下上抛这一条的 id，且不再冒到画布壳上', () => {
    const seen = vi.fn()
    const host = defineComponent({
      setup: () => () =>
        h('div', { onPointerdown: seen }, [h(CanvasEdgeLayer, propsOf())]),
    })
    const wrapper = mount(host)
    wrapper
      .get('[data-test="edge-hit"]')
      .element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))

    const picked = wrapper.findComponent(CanvasEdgeLayer).emitted('pick') ?? []

    expect(picked).toHaveLength(1)
    expect(picked[0]?.[0]).toBe('e1')
    expect(seen).not.toHaveBeenCalled()
  })

  /** 验证右键按下不会触发连线选中。 */
  it('右键按下不上抛选中', () => {
    const wrapper = mountLayer()
    wrapper
      .get('[data-test="edge-hit"]')
      .element.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 2 }),
      )

    expect(wrapper.emitted('pick')).toBeUndefined()
  })

  /** 验证双击连线时按落点弧长插入拐点。 */
  it('双击线上一点，按弧长插一个拐点', () => {
    const wrapper = mountLayer()
    fire(wrapper, 'dblclick', { x: 244, y: 36 })

    const inserted =
      wrapper.emitted<[string, readonly Twin2dWaypoint[]]>('insert')

    expect(inserted?.[0]?.[0]).toBe('e1')
    expect(inserted?.[0]?.[1]).toEqual([{ x: 240, y: 40 }])
  })

  /** 验证坐标换算不可用时双击不插入拐点。 */
  it('落点算不出来（舞台还没挂上）时一个拐点都不插', () => {
    const wrapper = mountLayer({ toDesign: () => null })
    fire(wrapper, 'dblclick', { x: 244, y: 36 })

    expect(wrapper.emitted('insert')).toBeUndefined()
  })
})
