/**
 * @fileoverview 校验图标图元渲染组件在空档、隐藏、组件名、精灵、资源与手绘模式下的元素输出、着色与样式映射行为。
 */
import { DtIcon } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { paintIco } from '../../src/paintText'
import Twin2dGlyph from '../../src/render/Twin2dGlyph.vue'
import type { Twin2dPaintCtx } from '../../src/paintCommon'
import type { Twin2dIconResolver } from '../../src/paintText'
import type { Twin2dNode } from '../../src/types'
import type {
  Twin2dDrawPart,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
} from '../../src/typesPrim'

// 测试用基础节点对象
const NODE: Twin2dNode = {
  id: 'n1',
  styleId: 's1',
  x: 0,
  y: 0,
  w: 200,
  h: 120,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '一号换热站',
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

const CTX: Twin2dPaintCtx = { node: NODE, boxW: 200, boxH: 120, idPrefix: 'a1' } // 测试用绘制上下文

// 测试用基础图标图元配置
const BASE: Twin2dIcoPrim = {
  id: 'glyph',
  kind: 'ico',
  at: { kind: 'flow' },
  size: { w: 28, h: 28 },
  minWidth: null,
  maxWidth: null,
  z: 2,
  opacity: 1,
  hidden: false,
  when: null,
  anim: null,
  transition: null,
  rotate: 0,
  scale: 1,
  transformOrigin: '50% 50%',
  pointerEvents: 'none',
  keepUpright: false,
  src: { kind: 'none' },
  color: 'var(--t2-accent)',
}

// 测试用手绘图标线段配置
const DRAW_PART: Twin2dDrawPart = {
  shape: { kind: 'line', x1: 0, y1: 12, x2: 24, y2: 12 },
  fill: { kind: 'none' },
  strokes: [
    {
      id: 'base',
      width: 4,
      color: 'var(--surface-panel)',
      dash: [],
      cap: 'round',
      join: 'round',
      opacity: 1,
      nonScaling: false,
    },
    {
      id: 'core',
      width: 2,
      color: 'var(--t2-accent)',
      dash: [],
      cap: 'round',
      join: 'round',
      opacity: 1,
      nonScaling: false,
    },
  ],
}

/**
 * 挂载图标组件并支持可选注入资源解析函数。
 * @param patch 图标图元覆盖项
 * @param resolveIcon 可选的图标资源路径解析函数
 */
function render(
  patch: Partial<Twin2dIcoPrim>,
  resolveIcon?: Twin2dIconResolver,
) {
  const slot = resolveIcon === undefined ? {} : { resolveIcon }
  return mount(Twin2dGlyph, {
    props: { prim: { ...BASE, ...patch }, ctx: CTX, ...slot },
  })
}

/** 验证空图标源与隐藏图标的渲染行为。 */
describe('空档与隐藏', () => {
  /** 验证 none 类型图标不输出任何 DOM 元素。 */
  it('none 档什么都不渲染', () => {
    expect(render({}).find('*').exists()).toBe(false)
  })

  /** 验证隐藏标志为真时不渲染图标元素。 */
  it('hidden 的图元整枝不渲染', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-vsl-tank' }

    expect(render({ src, hidden: true }).find('svg').exists()).toBe(false)
  })
})

/** 验证图标名模式委托给 DtIcon 组件并传递尺寸与颜色。 */
describe('name 档', () => {
  /** 验证图标注册名透传至 DtIcon。 */
  it('交给 DtIcon，注册名原样传下去', () => {
    const src: Twin2dIcoSrc = { kind: 'name', name: 'activity' }

    const icon = render({ src }).findComponent(DtIcon)
    expect(icon.exists()).toBe(true)
    expect(icon.props('name')).toBe('activity')
  })

  /** 验证数值宽度作为 DtIcon 的尺寸属性传递。 */
  it('像素宽度当 DtIcon 的边长', () => {
    const src: Twin2dIcoSrc = { kind: 'name', name: 'activity' }

    const wrapper = render({ src, size: { w: 40, h: 40 } })

    expect(wrapper.findComponent(DtIcon).props('size')).toBe(40)
  })

  /** 验证非像素宽度时 DtIcon 回落至默认尺寸。 */
  it('百分比宽度不往下传，让 DtIcon 用自己的缺省', () => {
    const src: Twin2dIcoSrc = { kind: 'name', name: 'activity' }

    const wrapper = render({ src, size: { w: '50%', h: '50%' } })

    expect(wrapper.findComponent(DtIcon).props('size')).toBe(18)
  })

  /** 验证 name 模式输出图标颜色内联样式。 */
  it('ico.color 生效', () => {
    const src: Twin2dIcoSrc = { kind: 'name', name: 'activity' }

    expect(render({ src }).attributes('style')).toContain(
      'color: var(--t2-accent)',
    )
  })
})

/** 验证精灵模式的元素属性、引用地址与分档着色规则。 */
describe('sprite 档', () => {
  /** 验证精灵图标使用固定 viewBox。 */
  it('外壳 viewBox 恒定，画幅由 <use> 贴合进来', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-src-solar' }

    expect(render({ src }).attributes('viewBox')).toBe('0 0 48 48')
  })

  /** 验证 use 元素 href 指向对应的 symbol 标识。 */
  it('<use> 指向 symbol 的 id', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-term-radiator' }

    expect(render({ src }).get('use').attributes('href')).toBe(
      '#ico-term-radiator',
    )
  })

  /** 验证单色精灵图标应用 color 内联样式。 */
  it('单色档吃 ico.color', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-vsl-tank' }

    expect(render({ src }).attributes('style')).toContain(
      'color: var(--t2-accent)',
    )
  })

  /** 验证多色插画精灵图标不输出 color 内联样式。 */
  it('插画式的四枚一个 color 声明都不产', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-src-waste-heat' }

    expect(render({ src }).attributes('style')).not.toContain('color:')
  })
})

/** 验证图片资源模式的地址解析、空值保护、着色与无障碍属性。 */
describe('asset 档', () => {
  /** 验证解析函数返回的地址直接写入 img src。 */
  it('注入的解析槽产出什么就是 src 什么', () => {
    const src: Twin2dIcoSrc = { kind: 'asset', ref: 'asset:7f3a' }

    const wrapper = render({ src }, (ref) => `/oss/icons/${ref}`)

    expect(wrapper.get('img').attributes('src')).toBe('/oss/icons/asset:7f3a')
  })

  /** 验证解析函数返回空串时合法 HTTPS 图片地址仍可渲染。 */
  it('素材库未解析到的 HTTPS 图片地址仍渲染成图标', () => {
    const url = 'https://cdn.example.test/pump.svg?sig=a%2Bb%2F#icon'
    const src: Twin2dIcoSrc = { kind: 'asset', ref: `  ${url}  ` }

    const wrapper = render({ src }, () => '')

    expect(wrapper.get('img').attributes('src')).toBe(url)
  })

  /** 验证未注入解析函数时不渲染图片元素。 */
  it('未注入解析槽时整枝不渲染，不留一个空 src', () => {
    const src: Twin2dIcoSrc = { kind: 'asset', ref: 'asset:7f3a' }

    const wrapper = render({ src })

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('src')
  })

  /** 验证解析函数返回空字符串时不渲染图片元素。 */
  it('解析槽回空串时同样不渲染', () => {
    const src: Twin2dIcoSrc = { kind: 'asset', ref: 'asset:7f3a' }

    const wrapper = render({ src }, () => '')

    expect(wrapper.find('img').exists()).toBe(false)
  })

  /** 验证图片资源模式不输出 color 内联样式。 */
  it('ico.color 对图片无效，不产 color 声明', () => {
    const src: Twin2dIcoSrc = { kind: 'asset', ref: 'asset:7f3a' }

    const wrapper = render({ src }, () => '/oss/icons/7f3a')

    expect(wrapper.attributes('style')).not.toContain('color:')
  })

  /** 验证图片资源图标使用空 alt 属性。 */
  it('是装饰件，不给辅助技术念图名', () => {
    const src: Twin2dIcoSrc = { kind: 'asset', ref: 'asset:7f3a' }

    const wrapper = render({ src }, () => '/oss/icons/7f3a')

    expect(wrapper.get('img').attributes('alt')).toBe('')
  })
})

/** 验证手绘矢量图标模式的 viewBox、绘制层序、渐变回退与着色。 */
describe('draw 档', () => {
  const src: Twin2dIcoSrc = {
    kind: 'draw',
    viewBox: [24, 24],
    parts: [DRAW_PART],
  }

  /** 验证手绘图标的 viewBox 来自 src.viewBox。 */
  it('画幅来自 src.viewBox', () => {
    expect(render({ src }).attributes('viewBox')).toBe('0 0 24 24')
  })

  /** 验证同一部件的多遍描边按文档序输出独立元素。 */
  it('一笔里的多遍描边按文档序各出一个元素', () => {
    const wrapper = render({ src })

    const widths = wrapper
      .findAll('line')
      .map((item) => item.attributes('stroke-width'))
    expect(widths).toEqual(['4', '2'])
  })

  /** 验证手绘元素保留 viewBox 坐标系下的几何属性。 */
  it('几何属性逐遍带上，坐标就是 viewBox 像素', () => {
    const wrapper = render({ src })

    expect(wrapper.get('line').attributes('x2')).toBe('24')
  })

  /** 验证多个手绘部件按文档顺序依次叠加渲染。 */
  it('多笔按文档序叠，后一笔画在前一笔上面', () => {
    const second: Twin2dDrawPart = {
      shape: { kind: 'ellipse', cx: 12, cy: 12, rx: 6, ry: 6 },
      fill: { kind: 'color', color: 'var(--t2-accent)' },
      strokes: [],
    }
    const twoParts: Twin2dIcoSrc = {
      kind: 'draw',
      viewBox: [24, 24],
      parts: [DRAW_PART, second],
    }

    const drawn = render({ src: twoParts }).findAll('line, ellipse')

    expect(drawn.map((item) => item.element.tagName)).toEqual([
      'line',
      'line',
      'ellipse',
    ])
  })

  /** 验证手绘部件引用渐变填充时回退为无填充。 */
  it('引渐变的填充退回不上色', () => {
    const gradientPart: Twin2dIcoSrc = {
      kind: 'draw',
      viewBox: [24, 24],
      parts: [
        {
          shape: { kind: 'rect', x: 0, y: 0, w: 24, h: 24, rx: 0 },
          fill: { kind: 'gradient', id: 'g1' },
          strokes: [],
        },
      ],
    }

    expect(render({ src: gradientPart }).get('rect').attributes('fill')).toBe(
      'none',
    )
  })

  /** 验证手绘图标输出 color 内联样式供 currentColor 使用。 */
  it('ico.color 生效（描边写的是 currentColor 时靠它取色）', () => {
    expect(render({ src }).attributes('style')).toContain(
      'color: var(--t2-accent)',
    )
  })
})

/** 验证图标组件的内联样式与动画类名与 paintIco 输出一致。 */
describe('样式只有一份真源', () => {
  /** 验证组件内联样式包含 paintIco 返回的全部样式声明。 */
  it('每一条内联样式都来自 paintIco', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-hx' }
    const prim: Twin2dIcoPrim = { ...BASE, src }

    const style = render({ src }).attributes('style') ?? ''

    for (const [key, value] of Object.entries(paintIco(prim, CTX).style)) {
      expect(style).toContain(`${key}: ${value}`)
    }
  })

  /** 验证组件关键帧动画类名与 paintIco 输出一致。 */
  it('keyframes 那一档的类名也来自 paintIco', () => {
    const src: Twin2dIcoSrc = { kind: 'sprite', id: 'ico-hx' }

    const wrapper = render({ src, anim: { kind: 'breathe', durationMs: 1200 } })

    expect(wrapper.classes()).toContain('t2-anim-breathe')
  })
})
