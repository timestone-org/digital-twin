/**
 * @fileoverview 校验图元递归渲染组件的宿主元素映射、子树递归、指针穿透、盒尺寸传递、条件隐藏、样式来源、文本来源与图标解析透传。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { paintBox } from '../../src/paintBox'
import { paintText } from '../../src/paintText'
import Twin2dPrimView from '../../src/render/Twin2dPrimView.vue'
import type { Twin2dState } from '../../src/kinds'
import type { Twin2dPaintCtx } from '../../src/paintCommon'
import type { Twin2dIconResolver, Twin2dSlotRead } from '../../src/paintText'
import type { Twin2dNode } from '../../src/types'
import type {
  Twin2dBorder,
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dLayout,
  Twin2dPrim as Twin2dPrimType,
  Twin2dPrimBase,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../../src/typesPrim'
import type { Twin2dVariantCtx } from '../../src/variants'

/** 按槽键读取口径与当前值的函数类型。 */
type SlotReader = (key: string) => Twin2dSlotRead | null

// 测试用节点对象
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

const CTX: Twin2dPaintCtx = { node: NODE, boxW: 200, boxH: 120, idPrefix: 'a1' } // 测试用非方形盒绘制上下文

// 测试用图元基础属性
const BASE: Omit<Twin2dPrimBase, 'id'> = {
  at: { kind: 'flow' },
  size: { w: 40, h: 40 },
  minWidth: null,
  maxWidth: null,
  z: 0,
  opacity: 1,
  hidden: false,
  when: null,
  anim: null,
  transition: null,
  rotate: 0,
  scale: 1,
  transformOrigin: '50% 50%',
  pointerEvents: 'auto',
  keepUpright: false,
}

// 测试用非对称内边距布局配置
const LAYOUT: Twin2dLayout = {
  flow: 'row',
  gap: 6,
  align: 'center',
  justify: 'start',
  wrap: false,
  pad: [4, 8, 12, 16],
}

// 测试用默认无边框配置
const BORDER: Twin2dBorder = {
  width: 0,
  style: 'none',
  color: '',
  sides: { top: true, right: true, bottom: true, left: true },
}

/**
 * 构造测试用容器图元。
 * @param patch 可选覆盖字段
 */
function boxOf(patch: Partial<Twin2dBoxPrim> = {}): Twin2dBoxPrim {
  return {
    ...BASE,
    id: 'shell',
    kind: 'box',
    layout: LAYOUT,
    fills: [],
    border: BORDER,
    radius: 0,
    shadows: [],
    backdropBlur: 0,
    clip: false,
    cursor: 'default',
    children: [],
    ...patch,
  }
}

/**
 * 构造测试用矢量图元。
 * @param patch 可选覆盖字段
 */
function vecOf(patch: Partial<Twin2dVecPrim> = {}): Twin2dVecPrim {
  return {
    ...BASE,
    id: 'outline',
    kind: 'vec',
    coord: 'px',
    shape: { kind: 'rect', x: 0, y: 0, w: 10, h: 10, rx: 0 },
    fill: { kind: 'none' },
    strokes: [],
    gradients: [],
    stretch: false,
    ...patch,
  }
}

/**
 * 构造测试用图标图元。
 * @param patch 可选覆盖字段
 */
function icoOf(patch: Partial<Twin2dIcoPrim> = {}): Twin2dIcoPrim {
  return {
    ...BASE,
    id: 'glyph',
    kind: 'ico',
    src: { kind: 'sprite', id: 'ico-hx' },
    color: 'currentColor',
    ...patch,
  }
}

/**
 * 构造测试用文本图元。
 * @param patch 可选覆盖字段
 */
function txtOf(patch: Partial<Twin2dTxtPrim> = {}): Twin2dTxtPrim {
  return {
    ...BASE,
    id: 'label',
    kind: 'txt',
    src: { kind: 'lit', text: '读数' },
    font: {},
    lineHeight: null,
    align: 'start',
    baseline: 'auto',
    nowrap: false,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
    ...patch,
  }
}

/**
 * 构造仅包含指定交互状态的变体上下文。
 * @param states 激活的交互状态列表
 */
function variantCtx(states: readonly Twin2dState[] = []): Twin2dVariantCtx {
  return {
    states: new Set(states),
    status: null,
    tags: new Map(),
    slots: new Map(),
    fields: new Map(),
  }
}

/**
 * 挂载图元渲染组件并按需传入读取与解析回调。
 * @param prim 待渲染图元
 * @param variant 变体求值上下文
 * @param read 可选的槽位读取函数
 * @param icon 可选的图标资源解析函数
 */
function render(
  prim: Twin2dPrimType,
  variant: Twin2dVariantCtx = variantCtx(),
  read?: SlotReader,
  icon?: Twin2dIconResolver,
) {
  const slots = {
    ...(read === undefined ? {} : { readSlot: read }),
    ...(icon === undefined ? {} : { resolveIcon: icon }),
  }
  return mount(Twin2dPrimView, { props: { prim, ctx: CTX, variant, ...slots } })
}

/** 验证四类图元各自渲染对应的宿主元素与公共属性。 */
describe('四种 kind 各落对宿主元素', () => {
  /** 验证容器图元渲染为 div 元素。 */
  it('box 落一个 div', () => {
    expect(render(boxOf()).html()).toMatch(/^<div/)
  })

  /** 验证矢量图元渲染为带 t2-vec 类名的 svg 元素。 */
  it('vec 交给叶子件，落一个 svg', () => {
    expect(render(vecOf()).get('svg').classes()).toContain('t2-vec')
  })

  /** 验证图标图元渲染为带 t2-glyph 类名的宿主元素。 */
  it('ico 交给叶子件，落一个图标宿主', () => {
    expect(render(icoOf()).get('svg').classes()).toContain('t2-glyph')
  })

  /** 验证文本图元渲染文本内容。 */
  it('txt 落一段文字', () => {
    expect(render(txtOf()).text()).toBe('读数')
  })

  /** 验证全部四类图元均挂载公共 t2-prim 类名。 */
  it('四档都带上 .t2-prim', () => {
    const prims = [boxOf(), vecOf(), icoOf(), txtOf()]

    const carried = prims.map((prim) =>
      render(prim).classes().includes('t2-prim'),
    )

    expect(carried).toEqual([true, true, true, true])
  })

  /** 验证全部四类图元均输出 data-prim-id 属性。 */
  it('四档宿主元素都挂上 data-prim-id 供样式工作台直操命中', () => {
    const prims = [
      boxOf({ id: 'p-box' }),
      vecOf({ id: 'p-vec' }),
      icoOf({ id: 'p-ico' }),
      txtOf({ id: 'p-txt' }),
    ]

    const ids = prims.map((prim) => render(prim).attributes('data-prim-id'))

    expect(ids).toEqual(['p-box', 'p-vec', 'p-ico', 'p-txt'])
  })
})

/** 验证多层容器图元树的递归渲染与同层顺序。 */
describe('递归', () => {
  /** 验证三层嵌套图元树的叶子节点正常渲染。 */
  it('三层树最深那层真渲染出来', () => {
    const leaf = txtOf({ id: 'leaf', src: { kind: 'lit', text: '最深一层' } })
    const mid = boxOf({ id: 'mid', children: [leaf] })

    const wrapper = render(boxOf({ children: [mid] }))

    expect(wrapper.findAll('div')).toHaveLength(3)
    expect(wrapper.text()).toBe('最深一层')
  })

  /** 验证同层子图元按声明顺序渲染。 */
  it('同层子图元按文档序渲染', () => {
    const first = txtOf({ id: 'a', src: { kind: 'lit', text: '甲' } })
    const second = txtOf({ id: 'b', src: { kind: 'lit', text: '乙' } })

    const wrapper = render(boxOf({ children: [first, second] }))

    expect(wrapper.text()).toBe('甲乙')
  })

  /** 验证多层嵌套容器下的矢量叶子图元正常渲染。 */
  it('嵌两个 box 也能一路递归到底', () => {
    const leaf = vecOf({ id: 'leaf' })
    const inner = boxOf({ id: 'inner', children: [leaf] })
    const mid = boxOf({ id: 'mid', children: [inner] })

    expect(
      render(boxOf({ children: [mid] }))
        .find('svg')
        .exists(),
    ).toBe(true)
  })
})

/** 验证容器禁用指针事件后子孙图元保持继承。 */
describe('pointerEvents 整枝生效', () => {
  /** 验证禁用指针事件的容器下默认子孙样式为 inherit。 */
  it('none 的 box 底下缺省的子孙都不吃指针', () => {
    const leaf = txtOf({ id: 'leaf' })
    const row = boxOf({ id: 'row', children: [leaf, vecOf({ id: 'mark' })] })
    const tip = boxOf({ opacity: 0, pointerEvents: 'none', children: [row] })

    const wrapper = render(tip)

    const values = wrapper
      .findAll('.t2-prim')
      .map((el) => (el.element as HTMLElement).style.pointerEvents)
    expect(values).toEqual(['none', 'inherit', 'inherit', 'inherit'])
  })
})

/** 验证子图元上下文按容器自身尺寸与内缩计算。 */
describe('子树拿到的盒尺寸是这个 box 自己的', () => {
  /** 验证像素尺寸容器将其宽高传递给子图元。 */
  it('像素尺寸直接落到子树', () => {
    const box = boxOf({ size: { w: 80, h: 60 }, children: [vecOf()] })

    expect(render(box).get('svg').attributes('viewBox')).toBe('0 0 80 60')
  })

  /** 验证百分比尺寸容器按父级对应轴换算子上下文尺寸。 */
  it('百分比各按父级那一轴换算', () => {
    const box = boxOf({ size: { w: '50%', h: '50%' }, children: [vecOf()] })

    expect(render(box).get('svg').attributes('viewBox')).toBe('0 0 100 60')
  })

  /** 验证自适应尺寸容器回落至父级盒尺寸。 */
  it('auto 回落父级盒尺寸', () => {
    const box = boxOf({ size: { w: 'auto', h: 'auto' }, children: [vecOf()] })

    expect(render(box).get('svg').attributes('viewBox')).toBe('0 0 200 120')
  })

  /** 验证填充定位容器扣除四向内缩后传递子盒尺寸。 */
  it('fill 一档按四向内缩算，上下归高、左右归宽', () => {
    const box = boxOf({
      at: { kind: 'fill', inset: [10, 20, 10, 20] },
      children: [vecOf()],
    })

    expect(render(box).get('svg').attributes('viewBox')).toBe('0 0 160 100')
  })

  /** 验证内缩超出父盒时子盒尺寸下限为 1。 */
  it('内缩把盒吃成负数时兜到 1', () => {
    const box = boxOf({
      at: { kind: 'fill', inset: ['100%', '100%', '100%', '100%'] },
      children: [vecOf()],
    })

    expect(render(box).get('svg').attributes('viewBox')).toBe('0 0 1 1')
  })
})

/** 验证隐藏标志与不满足条件的图元及子树不会渲染。 */
describe('整枝不渲染', () => {
  /** 验证隐藏容器连同其子树均不输出到 DOM。 */
  it('hidden 的 box 连子树一起不渲染', () => {
    const leaf = txtOf({ src: { kind: 'lit', text: '隐藏枝里的字' } })

    const wrapper = render(boxOf({ hidden: true, children: [leaf] }))

    expect(wrapper.find('div').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('隐藏枝里的字')
  })

  /** 验证显示条件不成立的容器连同子树均不渲染。 */
  it('when 不成立的 box 连子树一起不渲染', () => {
    const leaf = txtOf({ src: { kind: 'lit', text: '悬浮才有的字' } })
    const box = boxOf({
      when: { kind: 'state', state: 'hover' },
      children: [leaf],
    })

    const wrapper = render(box)

    expect(wrapper.find('div').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('悬浮才有的字')
  })

  /** 验证显示条件成立时容器及子树正常渲染。 */
  it('when 成立时照常渲染', () => {
    const leaf = txtOf({ src: { kind: 'lit', text: '悬浮才有的字' } })
    const box = boxOf({
      when: { kind: 'state', state: 'hover' },
      children: [leaf],
    })

    expect(render(box, variantCtx(['hover'])).text()).toBe('悬浮才有的字')
  })

  /** 验证变体上下文传递至深层子图元以独立求值显示条件。 */
  it('深处的 when 各自判，求值上下文一路传下去', () => {
    const always = txtOf({ id: 'a', src: { kind: 'lit', text: '常在' } })
    const onHover = txtOf({
      id: 'b',
      when: { kind: 'state', state: 'hover' },
      src: { kind: 'lit', text: '悬浮' },
    })
    const mid = boxOf({ id: 'mid', children: [always, onHover] })
    const tree = boxOf({ children: [mid] })

    expect(render(tree).text()).toBe('常在')
    expect(render(tree, variantCtx(['hover'])).text()).toBe('常在悬浮')
  })

  /** 验证隐藏的叶子图元不渲染。 */
  it('hidden 的叶子也整枝不渲染', () => {
    expect(
      render(vecOf({ hidden: true }))
        .find('svg')
        .exists(),
    ).toBe(false)
    expect(render(txtOf({ hidden: true })).text()).toBe('')
  })
})

/** 验证渲染组件的样式声明与动画类名均与绘制函数一致。 */
describe('样式只有一份真源', () => {
  /** 验证容器图元内联样式包含 paintBox 的全部声明。 */
  it('box 每一条内联样式都来自 paintBox', () => {
    const prim = boxOf()

    const style = render(prim).attributes('style') ?? ''

    for (const [key, value] of Object.entries(paintBox(prim, CTX).style)) {
      expect(style).toContain(`${key}: ${value}`)
    }
  })

  /** 验证文本图元内联样式包含 paintText 的全部声明。 */
  it('txt 每一条内联样式都来自 paintText', () => {
    const prim = txtOf({ nowrap: true, ellipsis: true })

    const style = render(prim).attributes('style') ?? ''

    for (const [key, value] of Object.entries(paintText(prim, CTX).style)) {
      expect(style).toContain(`${key}: ${value}`)
    }
  })

  /** 验证关键帧动画类名与周期变量正确输出。 */
  it('keyframes 那一档的类名也来自 paint', () => {
    const wrapper = render(boxOf({ anim: { kind: 'pulse', durationMs: 900 } }))

    expect(wrapper.classes()).toContain('t2-anim-pulse')
    expect(wrapper.attributes('style')).toContain('--t2-anim-dur: 900ms')
  })

  /** 验证数字字体族文本图元挂载 t2-digit 类名。 */
  it('数字字体那一档挂上 .t2-digit', () => {
    const prim = txtOf({ font: { family: 'var(--font-digit)' } })

    expect(render(prim).classes()).toContain('t2-digit')
  })
})

/** 验证文本图元的各类数据来源、格式化、透传与标题属性。 */
describe('txt 的显示串', () => {
  /** 验证 label 来源输出节点显示名称。 */
  it('label 档读节点显示名', () => {
    expect(render(txtOf({ src: { kind: 'label' } })).text()).toBe('一号换热站')
  })

  /** 验证 id 来源输出节点标识。 */
  it('id 档读节点 id', () => {
    expect(render(txtOf({ src: { kind: 'id' } })).text()).toBe('n1')
  })

  /** 验证 slot 来源按槽位配置输出精度与单位。 */
  it('slot 档走槽位口径出精度与单位', () => {
    /** 返回固定功率读数。 */
    const read: SlotReader = () => ({
      slot: {
        precision: 1,
        format: 'auto',
        unit: 'kW',
        enumMap: {},
        placeholder: '',
      },
      value: 63.4,
      state: 'ok',
      reason: '',
    })

    const wrapper = render(
      txtOf({ src: { kind: 'slot', slot: 'p' } }),
      undefined,
      read,
    )

    expect(wrapper.text()).toBe('63.4 kW')
  })

  /** 验证未注入读取回调时 slot 来源输出占位符。 */
  it('未注入取数槽时 slot 档显示占位符', () => {
    expect(render(txtOf({ src: { kind: 'slot', slot: 'p' } })).text()).toBe('—')
  })

  /** 验证槽位读取函数透传至深层子文本图元。 */
  it('取数槽一路传到最深那层', () => {
    /** 返回固定流量读数。 */
    const read: SlotReader = () => ({
      slot: {
        precision: 0,
        format: 'auto',
        unit: 't/h',
        enumMap: {},
        placeholder: '',
      },
      value: 12,
      state: 'ok',
      reason: '',
    })
    const leaf = txtOf({ id: 'leaf', src: { kind: 'slot', slot: 'q' } })
    const mid = boxOf({ id: 'mid', children: [leaf] })

    const wrapper = render(boxOf({ children: [mid] }), undefined, read)

    expect(wrapper.text()).toBe('12 t/h')
  })

  /** 验证启用 titleAttr 时输出完整文本至 title 属性。 */
  it('titleAttr 把完整文本挂到 title 上', () => {
    const prim = txtOf({
      titleAttr: true,
      src: { kind: 'lit', text: '很长的一段' },
    })

    expect(render(prim).attributes('title')).toBe('很长的一段')
  })

  /** 验证空文本不输出 title 属性。 */
  it('空文本不挂 title', () => {
    const prim = txtOf({ titleAttr: true, src: { kind: 'lit', text: '' } })

    expect(render(prim).attributes('title')).toBeUndefined()
  })
})

/** 验证图标资源解析函数在递归图元树中的透传与缺省保护。 */
describe('素材解析槽', () => {
  /** 验证图标解析回调透传至深层图标图元。 */
  it('注入的解析槽一路传到 ico 那一档', () => {
    const leaf = icoOf({
      id: 'leaf',
      src: { kind: 'asset', ref: 'asset:7f3a' },
    })
    const tree = boxOf({ children: [boxOf({ id: 'mid', children: [leaf] })] })

    const wrapper = render(tree, undefined, undefined, (ref) => `/oss/${ref}`)

    expect(wrapper.get('img').attributes('src')).toBe('/oss/asset:7f3a')
  })

  /** 验证未注入解析回调时不渲染图片资源图标。 */
  it('未注入时 asset 档不渲染', () => {
    const prim = icoOf({ src: { kind: 'asset', ref: 'asset:7f3a' } })

    expect(render(prim).find('img').exists()).toBe(false)
  })
})
