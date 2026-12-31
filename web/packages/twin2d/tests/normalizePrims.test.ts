/**
 * @fileoverview 图元及子属性归一化测试，覆盖图元结构、深度限制、摆位、几何、外观、动效、来源与补丁。
 */
import { describe, expect, it } from 'vitest'

import {
  colorOr,
  normalizeAnim,
  normalizeBorder,
  normalizeDrawParts,
  normalizeFills,
  normalizeFont,
  normalizeGradients,
  normalizeIcoSrc,
  normalizeLayout,
  normalizeOutline,
  normalizePad,
  normalizePaint,
  normalizePlacement,
  normalizePrim,
  normalizePrimPatch,
  normalizePrims,
  normalizeRadius,
  normalizeShadows,
  normalizeShape,
  normalizeSize,
  normalizeStops,
  normalizeStrokes,
  normalizeTransition,
  normalizeTxtSrc,
  optionalLen,
  unitOr,
} from '../src/normalizePrims'
import type { Twin2dBoxPrim, Twin2dTxtPrim } from '../src/typesPrim'

const BOX = { id: 'root', kind: 'box' } // 基础盒图元夹具

/** 验证单图元归一化规则。 */
describe('normalizePrim', () => {
  /** 验证非对象输入返回空。 */
  it('不是对象的一条不成图元', () => {
    expect(normalizePrim(null, 0)).toBeNull()
    expect(normalizePrim([1], 0)).toBeNull()
  })

  /** 验证未知或缺失类型时丢弃图元。 */
  it('kind 认不出整条丢弃，不许静默降级成 box', () => {
    expect(normalizePrim({ id: 'a', kind: 'gauge' }, 0)).toBeNull()
    expect(normalizePrim({ id: 'a' }, 0)).toBeNull()
  })

  /** 验证缺失或空白标识时丢弃图元。 */
  it('缺 id 整条丢弃——补 id 会让所有补丁寻址不到它', () => {
    expect(normalizePrim({ kind: 'box' }, 0)).toBeNull()
    expect(normalizePrim({ id: '   ', kind: 'box' }, 0)).toBeNull()
  })

  /** 验证数字标识转为字符串保留。 */
  it('数字 id 走 String() 化', () => {
    expect(normalizePrim({ id: 7, kind: 'box' }, 0)?.id).toBe('7')
  })

  /** 验证公共属性在缺省时补齐默认值。 */
  it('公共十六项在没配任何东西时也各有一个值', () => {
    const prim = normalizePrim(BOX, 0)
    expect(prim).not.toBeNull()
    expect(prim).toMatchObject({
      at: { kind: 'flow' },
      size: { w: 'auto', h: 'auto' },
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
    })
  })

  /** 验证显式配置的公共属性均被完整保留。 */
  it('十六项逐个可配，一个都不许在归一化里丢掉', () => {
    const prim = normalizePrim(
      {
        ...BOX,
        minWidth: 188,
        maxWidth: '80%',
        z: 4,
        opacity: 0.5,
        hidden: true,
        when: { kind: 'state', state: 'hover' },
        rotate: 30,
        scale: 1.08,
        transformOrigin: '50% 100%',
        pointerEvents: 'none',
        keepUpright: true,
      },
      0,
    )
    expect(prim).toMatchObject({
      minWidth: 188,
      maxWidth: '80%',
      z: 4,
      opacity: 0.5,
      hidden: true,
      when: { kind: 'state', state: 'hover' },
      rotate: 30,
      scale: 1.08,
      transformOrigin: '50% 100%',
      pointerEvents: 'none',
      keepUpright: true,
    })
  })

  /** 验证不透明度限制在 0 到 1 之间且非法值回退默认值。 */
  it('opacity 夹到 0..1，非有限数回缺省', () => {
    expect(normalizePrim({ ...BOX, opacity: 4 }, 0)?.opacity).toBe(1)
    expect(normalizePrim({ ...BOX, opacity: -2 }, 0)?.opacity).toBe(0)
    expect(normalizePrim({ ...BOX, opacity: Number.NaN }, 0)?.opacity).toBe(1)
  })

  /** 验证非正或无效缩放值回退为 1。 */
  it('⚠ scale 走尺寸类正数：0 与负数回 1，0 会让整枝塌成一个点且一处不报错', () => {
    expect(normalizePrim({ ...BOX, scale: 0 }, 0)?.scale).toBe(1)
    expect(normalizePrim({ ...BOX, scale: -1.5 }, 0)?.scale).toBe(1)
    expect(normalizePrim({ ...BOX, scale: Number.NaN }, 0)?.scale).toBe(1)
    expect(normalizePrim({ ...BOX, scale: 0.5 }, 0)?.scale).toBe(0.5)
  })
})

/** 验证图元列表与递归深度归一化规则。 */
describe('normalizePrims', () => {
  /** 验证非数组输入返回空数组。 */
  it('非数组收成空数组', () => {
    expect(normalizePrims(undefined, 0)).toEqual([])
    expect(normalizePrims({ id: 'a' }, 0)).toEqual([])
  })

  /** 验证同层重复标识仅保留首次出现的图元。 */
  it('同层重复 id 只留第一条', () => {
    const prims = normalizePrims(
      [
        { id: 'a', kind: 'box' },
        { id: 'a', kind: 'txt' },
        { id: 'b', kind: 'txt' },
      ],
      0,
    )
    expect(prims.map((prim) => `${prim.id}:${prim.kind}`)).toEqual([
      'a:box',
      'b:txt',
    ])
  })

  /** 验证达到深度上限时返回空数组。 */
  it('深度到上限 6 一律归空数组，不抛错', () => {
    expect(normalizePrims([BOX], 6)).toEqual([])
    expect(normalizePrims([BOX], 7)).toEqual([])
    expect(normalizePrims([BOX], 5)).toHaveLength(1)
  })

  /** 验证深度上限截断子节点而保留父节点。 */
  it('第 6 层的子树被截断，第 5 层还在', () => {
    const leaf = { id: 'l6', kind: 'box' }
    let node: Record<string, unknown> = { id: 'l5', kind: 'box' }
    node = { ...node, children: [leaf] }
    const prims = normalizePrims([node], 5)
    const fifth = prims[0]
    expect(fifth?.kind).toBe('box')
    expect((fifth as Twin2dBoxPrim).children).toEqual([])
  })

  /** 验证嵌套子树独立递归并按层去重。 */
  it('子树逐层递归且各层自己去重', () => {
    const prims = normalizePrims(
      [
        {
          ...BOX,
          children: [
            { id: 'c1', kind: 'txt' },
            { id: 'c1', kind: 'ico' },
            { id: '', kind: 'txt' },
          ],
        },
      ],
      0,
    )
    const children = (prims[0] as Twin2dBoxPrim).children
    expect(children.map((child) => child.id)).toEqual(['c1'])
  })
})

/** 验证盒图元归一化规则。 */
describe('box 图元', () => {
  /** 验证盒图元外观属性默认值。 */
  it('外观各项都有缺省', () => {
    const prim = normalizePrim(BOX, 0) as Twin2dBoxPrim
    expect(prim).toMatchObject({
      layout: {
        flow: 'row',
        gap: 0,
        align: 'start',
        justify: 'start',
        wrap: false,
        pad: [0, 0, 0, 0],
      },
      fills: [],
      radius: 0,
      shadows: [],
      backdropBlur: 0,
      clip: false,
      cursor: 'default',
      children: [],
    })
  })

  /** 验证负模糊半径回退为零且光标按白名单过滤。 */
  it('backdropBlur 负数回 0，cursor 走白名单', () => {
    const prim = normalizePrim(
      { ...BOX, backdropBlur: -3, cursor: 'crosshair' },
      0,
    ) as Twin2dBoxPrim
    expect(prim.backdropBlur).toBe(0)
    expect(prim.cursor).toBe('default')
    expect(
      (normalizePrim({ ...BOX, cursor: 'help' }, 0) as Twin2dBoxPrim).cursor,
    ).toBe('help')
  })
})

/** 验证矢量图元归一化规则。 */
describe('vec 图元', () => {
  /** 验证非法或缺失几何时回退为整格矩形。 */
  it('几何画不出来时落回整格矩形而不是丢掉整个图元', () => {
    const prim = normalizePrim({ id: 'v', kind: 'vec' }, 0)
    expect(prim).toMatchObject({
      id: 'v',
      coord: 'unit',
      shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1, rx: 0 },
      fill: { kind: 'none' },
      strokes: [],
      gradients: [],
      stretch: false,
    })
  })

  /** 验证坐标系口径与拉伸开关可正常保留。 */
  it('坐标口径与拉伸开关都可配', () => {
    const prim = normalizePrim(
      {
        id: 'v',
        kind: 'vec',
        coord: 'px',
        stretch: true,
        shape: { kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4 },
      },
      0,
    )
    expect(prim).toMatchObject({
      coord: 'px',
      stretch: true,
      shape: { kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4 },
    })
  })
})

/** 验证图标图元归一化规则。 */
describe('ico 图元', () => {
  /** 验证图标图元默认空来源与继承前景色。 */
  it('缺省是空档 + currentColor', () => {
    expect(normalizePrim({ id: 'i', kind: 'ico' }, 0)).toMatchObject({
      src: { kind: 'none' },
      color: 'currentColor',
    })
  })

  /** 验证图标颜色去除首尾空白后保留。 */
  it('颜色照收', () => {
    expect(
      normalizePrim({ id: 'i', kind: 'ico', color: ' var(--x) ' }, 0),
    ).toMatchObject({ color: 'var(--x)' })
  })
})

/** 验证文本图元归一化规则。 */
describe('txt 图元', () => {
  /** 验证文本图元默认来源、字体与排版属性。 */
  it('缺省是空字面量、跟随主题的字体与不描边', () => {
    const prim = normalizePrim({ id: 't', kind: 'txt' }, 0) as Twin2dTxtPrim
    expect(prim).toMatchObject({
      src: { kind: 'lit', text: '' },
      font: {},
      align: 'start',
      baseline: 'auto',
      nowrap: false,
      ellipsis: false,
      titleAttr: false,
      shadows: [],
      outline: null,
    })
  })

  /** 验证文本排版开关与描边配置保留。 */
  it('排版开关与描边字都可配', () => {
    const prim = normalizePrim(
      {
        id: 't',
        kind: 'txt',
        align: 'center',
        baseline: 'center',
        nowrap: true,
        ellipsis: true,
        titleAttr: true,
        outline: { width: 2, color: 'red' },
      },
      0,
    ) as Twin2dTxtPrim
    expect(prim).toMatchObject({
      align: 'center',
      baseline: 'center',
      nowrap: true,
      ellipsis: true,
      titleAttr: true,
      outline: { width: 2, color: 'red' },
    })
  })
})

/** 验证摆位方式归一化规则。 */
describe('normalizePlacement', () => {
  /** 验证未知摆位类型回退为流式摆位。 */
  it('认不出一律回 flow', () => {
    expect(normalizePlacement(null)).toEqual({ kind: 'flow' })
    expect(normalizePlacement({ kind: 'sticky' })).toEqual({ kind: 'flow' })
    expect(normalizePlacement({ kind: 'flow' })).toEqual({ kind: 'flow' })
  })

  /** 验证铺满摆位的四边内缩默认补零。 */
  it('fill 的内缩四值缺席补 0', () => {
    expect(normalizePlacement({ kind: 'fill' })).toEqual({
      kind: 'fill',
      inset: [0, 0, 0, 0],
    })
    expect(
      normalizePlacement({ kind: 'fill', inset: [1, '2%', 'auto', '3em'] }),
    ).toEqual({ kind: 'fill', inset: [1, '2%', 'auto', '3em'] })
  })

  /** 验证绝对摆位的四边可选与位移默认值。 */
  it('abs 的四边各自可缺席，位移串缺省 0', () => {
    expect(normalizePlacement({ kind: 'abs', left: 4, bottom: 'zz' })).toEqual({
      kind: 'abs',
      left: 4,
      right: null,
      top: null,
      bottom: null,
      tx: '0',
      ty: '0',
    })
    expect(
      normalizePlacement({ kind: 'abs', tx: '-50%', ty: '-115%' }),
    ).toMatchObject({ tx: '-50%', ty: '-115%' })
  })

  /** 验证锚点摆位的未知锚点回退为中心。 */
  it('anchor 认不出的锚点回中心', () => {
    expect(normalizePlacement({ kind: 'anchor' })).toEqual({
      kind: 'anchor',
      anchor: 'c',
      dx: 0,
      dy: 0,
    })
    expect(
      normalizePlacement({ kind: 'anchor', anchor: 'tr', dx: 2, dy: -3 }),
    ).toEqual({ kind: 'anchor', anchor: 'tr', dx: 2, dy: -3 })
  })

  /** 验证周长摆位参数限制在 0 到 1 之间。 */
  it('perim 的周长参数夹到 0..1', () => {
    expect(
      normalizePlacement({ kind: 'perim', t: 1.4, gap: 6, dx: 1, dy: 2 }),
    ).toEqual({ kind: 'perim', t: 1, gap: 6, dx: 1, dy: 2 })
    expect(normalizePlacement({ kind: 'perim' })).toEqual({
      kind: 'perim',
      t: 0,
      gap: 0,
      dx: 0,
      dy: 0,
    })
  })
})

/** 验证矢量几何形状归一化规则。 */
describe('normalizeShape', () => {
  /** 验证非对象或未知几何类型返回空。 */
  it('不是对象与认不出的 kind 都判非法', () => {
    expect(normalizeShape(null)).toBeNull()
    expect(normalizeShape({ kind: 'star' })).toBeNull()
  })

  /** 验证空白路径指令返回空并保留有效路径。 */
  it('path 的 d 为空就没有几何', () => {
    expect(normalizeShape({ kind: 'path', d: '  ' })).toBeNull()
    expect(normalizeShape({ kind: 'path', d: ' M0 0 ' })).toEqual({
      kind: 'path',
      d: 'M0 0',
    })
  })

  /** 验证矩形要求正宽高且负圆角回退为零。 */
  it('rect 宽高必须为正，圆角负数回 0', () => {
    expect(normalizeShape({ kind: 'rect', w: 0, h: 2 })).toBeNull()
    expect(normalizeShape({ kind: 'rect', w: 2, h: -1 })).toBeNull()
    expect(normalizeShape({ kind: 'rect', w: 2, h: 3, rx: -5 })).toEqual({
      kind: 'rect',
      x: 0,
      y: 0,
      w: 2,
      h: 3,
      rx: 0,
    })
  })

  /** 验证椭圆要求双轴半径为正。 */
  it('ellipse 两个半径必须为正', () => {
    expect(normalizeShape({ kind: 'ellipse', rx: 1 })).toBeNull()
    expect(
      normalizeShape({ kind: 'ellipse', cx: 5, cy: 6, rx: 1, ry: 2 }),
    ).toEqual({ kind: 'ellipse', cx: 5, cy: 6, rx: 1, ry: 2 })
  })

  /** 验证直线缺省端点坐标补零。 */
  it('line 四个坐标缺席补 0', () => {
    expect(normalizeShape({ kind: 'line' })).toEqual({
      kind: 'line',
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
    })
  })

  /** 验证折线过滤无效顶点且少于两点时返回空。 */
  it('poly 丢掉坐标取不到数的点，不足两点就不是一段几何', () => {
    expect(
      normalizeShape({ kind: 'poly', points: [[0, 0], [1, 'x'], 3] }),
    ).toBeNull()
    expect(
      normalizeShape({
        kind: 'poly',
        points: [
          [0, 0],
          [1, 'z'],
          [2, 3],
        ],
        closed: true,
      }),
    ).toEqual({
      kind: 'poly',
      points: [
        [0, 0],
        [2, 3],
      ],
      closed: true,
    })
  })
})

/** 验证填充层与描边遍归一化规则。 */
describe('填充与描边', () => {
  /** 验证缺失标识或未知填充类型被丢弃。 */
  it('缺 id 或 kind 认不出的一层整条丢弃', () => {
    expect(normalizeFills([{ kind: 'solid' }, 3])).toEqual([])
    expect(normalizeFills([{ id: 'f', kind: 'mesh' }])).toEqual([])
    expect(normalizeFills('nope')).toEqual([])
  })

  /** 验证五种填充类型的默认属性。 */
  it('五档填充各自的缺省', () => {
    expect(
      normalizeFills([
        { id: 'a', kind: 'solid' },
        { id: 'b', kind: 'linear' },
        { id: 'c', kind: 'radial' },
        { id: 'd', kind: 'repeat' },
        { id: 'e', kind: 'image', ref: 'asset:1' },
      ]),
    ).toEqual([
      { kind: 'solid', id: 'a', color: 'currentColor', opacity: 1 },
      { kind: 'linear', id: 'b', angle: 0, stops: [], opacity: 1 },
      {
        kind: 'radial',
        id: 'c',
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [],
        opacity: 1,
      },
      {
        kind: 'repeat',
        id: 'd',
        angle: 0,
        color: 'currentColor',
        width: 1,
        gap: 4,
        opacity: 1,
      },
      { kind: 'image', id: 'e', ref: 'asset:1', fit: 'cover', opacity: 1 },
    ])
  })

  /** 验证缺少引用的图片填充层被丢弃。 */
  it('底图没有 ref 就整层丢弃', () => {
    expect(normalizeFills([{ id: 'e', kind: 'image' }])).toEqual([])
  })

  /** 验证重复条纹填充的线宽与间距为正数。 */
  it('条纹的线宽与缝隙必须为正', () => {
    expect(
      normalizeFills([{ id: 'd', kind: 'repeat', width: 0, gap: -2 }]),
    ).toMatchObject([{ width: 1, gap: 4 }])
  })

  /** 验证重复标识的填充层仅保留首条。 */
  it('同 id 的填充层只留第一条', () => {
    expect(
      normalizeFills([
        { id: 'a', kind: 'solid', color: 'red' },
        { id: 'a', kind: 'solid', color: 'blue' },
      ]),
    ).toMatchObject([{ color: 'red' }])
  })

  /** 验证描边缺省属性。 */
  it('描边缺省成 1px currentColor 的实线', () => {
    expect(normalizeStrokes([{ id: 's' }])).toEqual([
      {
        id: 's',
        width: 1,
        color: 'currentColor',
        dash: [],
        cap: 'butt',
        join: 'miter',
        opacity: 1,
        nonScaling: false,
      },
    ])
  })

  /** 验证线宽为 0 时回退到默认正线宽。 */
  it('线宽给 0 时落回 1——SVG 什么都不画只像画得难看', () => {
    expect(normalizeStrokes([{ id: 's', width: 0 }])).toMatchObject([
      { width: 1 },
    ])
  })

  /** 验证虚线段长列表过滤非法与负数项。 */
  it('虚线里非有限与负数的段长逐个丢弃', () => {
    expect(
      normalizeStrokes([{ id: 's', dash: [4, -1, 'x', 2, Number.NaN] }]),
    ).toMatchObject([{ dash: [4, 2] }])
  })

  /** 验证非对象或缺失标识的描边遍被丢弃。 */
  it('非对象与缺 id 的描边遍丢弃', () => {
    expect(normalizeStrokes([null, { width: 2 }])).toEqual([])
  })
})

/** 验证阴影、色标与渐变定义归一化规则。 */
describe('阴影、色标与渐变', () => {
  /** 验证阴影缺省值及负模糊半径归零。 */
  it('阴影缺省全 0，模糊半径负数回 0', () => {
    expect(normalizeShadows([{ id: 'sh', blur: -4 }])).toEqual([
      {
        id: 'sh',
        inset: false,
        x: 0,
        y: 0,
        blur: 0,
        spread: 0,
        color: 'currentColor',
      },
    ])
  })

  /** 验证阴影过滤非法项并按标识去重。 */
  it('阴影非对象与缺 id 的整条丢弃、同 id 只留第一条', () => {
    expect(normalizeShadows(['x', { inset: true }])).toEqual([])
    expect(
      normalizeShadows([
        { id: 'sh', x: 1 },
        { id: 'sh', x: 2 },
      ]),
    ).toMatchObject([{ x: 1 }])
  })

  /** 验证色标位置限制在 0 到 1 之间并过滤非法项。 */
  it('色标的 at 夹到 0..1，非对象与缺 id 丢弃', () => {
    expect(normalizeStops([{ id: 'p', at: 3 }, 7, { at: 0.5 }])).toEqual([
      { id: 'p', color: 'currentColor', at: 1 },
    ])
  })

  /** 验证线性与径向渐变的默认参数。 */
  it('渐变两档各自的缺省', () => {
    expect(
      normalizeGradients([
        { id: 'g1', kind: 'linear' },
        { id: 'g2', kind: 'radial' },
      ]),
    ).toEqual([
      { kind: 'linear', id: 'g1', x1: 0, y1: 0, x2: 1, y2: 0, stops: [] },
      {
        kind: 'radial',
        id: 'g2',
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        fx: 0.5,
        fy: 0.5,
        stops: [],
      },
    ])
  })

  /** 验证无效渐变条目被丢弃。 */
  it('渐变非对象、缺 id、kind 认不出都丢弃', () => {
    expect(normalizeGradients([1, { kind: 'linear' }, { id: 'g' }])).toEqual([])
  })

  /** 验证矢量上色类型的合法化与回退。 */
  it('SVG 上色三档，引不到的渐变退回不上色', () => {
    expect(normalizePaint(null)).toEqual({ kind: 'none' })
    expect(normalizePaint({ kind: 'conic' })).toEqual({ kind: 'none' })
    expect(normalizePaint({ kind: 'gradient' })).toEqual({ kind: 'none' })
    expect(normalizePaint({ kind: 'gradient', id: 'g1' })).toEqual({
      kind: 'gradient',
      id: 'g1',
    })
    expect(normalizePaint({ kind: 'color' })).toEqual({
      kind: 'color',
      color: 'currentColor',
    })
  })
})

/** 验证盒布局、边框、圆角与尺寸辅助归一化。 */
describe('盒零件', () => {
  /** 验证布局字段按白名单取值且负间距归零。 */
  it('布局走白名单，间距负数回 0', () => {
    expect(normalizeLayout(null)).toEqual({
      flow: 'row',
      gap: 0,
      align: 'start',
      justify: 'start',
      wrap: false,
      pad: [0, 0, 0, 0],
    })
    expect(
      normalizeLayout({
        flow: 'col',
        gap: -8,
        align: 'center',
        justify: 'between',
        wrap: true,
        pad: [1, 2, 3, 4],
      }),
    ).toEqual({
      flow: 'col',
      gap: 0,
      align: 'center',
      justify: 'between',
      wrap: true,
      pad: [1, 2, 3, 4],
    })
  })

  /** 验证非四元内边距回退为零且单格非法值归零。 */
  it('内边距长度不是 4 一律整条回缺省，取不到数的一格回 0', () => {
    expect(normalizePad([1, 2, 3])).toEqual([0, 0, 0, 0])
    expect(normalizePad('x')).toEqual([0, 0, 0, 0])
    expect(normalizePad([-1, 'x', 2, 3])).toEqual([0, 0, 2, 3])
  })

  /** 验证缺省边框配置。 */
  it('边框缺省四边全画、宽度 0', () => {
    expect(normalizeBorder(undefined)).toEqual({
      width: 0,
      style: 'solid',
      color: 'currentColor',
      sides: { top: true, right: true, bottom: true, left: true },
    })
  })

  /** 验证边框宽度、线型与单边开关归一化。 */
  it('边框的宽度负数回 0，线型走白名单，单边可关', () => {
    expect(
      normalizeBorder({
        width: -2,
        style: 'groove',
        color: ' red ',
        sides: { top: false },
      }),
    ).toEqual({
      width: 0,
      style: 'solid',
      color: 'red',
      sides: { top: false, right: true, bottom: true, left: true },
    })
  })

  /** 验证数值、胶囊与四元数组三种圆角形式。 */
  it('圆角三形', () => {
    expect(normalizeRadius('pill')).toBe('pill')
    expect(normalizeRadius([1, 2, 3, -4])).toEqual([1, 2, 3, 0])
    expect(normalizeRadius(6)).toBe(6)
    expect(normalizeRadius(-6)).toBe(0)
    expect(normalizeRadius([1, 2, 3])).toBe(0)
    expect(normalizeRadius('big')).toBe(0)
  })

  /** 验证缺失尺寸默认设为 auto。 */
  it('尺寸缺席即 auto', () => {
    expect(normalizeSize(null)).toEqual({ w: 'auto', h: 'auto' })
    expect(normalizeSize({ w: 24, h: '50%' })).toEqual({ w: 24, h: '50%' })
  })

  /** 验证可选长度的合法格式解析。 */
  it('可缺席长度只认四种口径', () => {
    expect(optionalLen(12)).toBe(12)
    expect(optionalLen(Number.NaN)).toBeNull()
    expect(optionalLen(' 50% ')).toBe('50%')
    expect(optionalLen('2em')).toBe('2em')
    expect(optionalLen('auto')).toBe('auto')
    expect(optionalLen('12')).toBe(12)
    expect(optionalLen('12px')).toBeNull()
    expect(optionalLen(undefined)).toBeNull()
  })

  /** 验证比例夹取与颜色默认回退。 */
  it('比例夹取与颜色回落', () => {
    expect(unitOr('0.4', 1)).toBe(0.4)
    expect(unitOr(9, 1)).toBe(1)
    expect(unitOr(null, 0.3)).toBe(0.3)
    expect(colorOr('  ')).toBe('currentColor')
    expect(colorOr(' #fff ')).toBe('#fff')
  })
})

/** 验证字体对象归一化规则。 */
describe('normalizeFont', () => {
  /** 验证非对象与空输入不写入字体键。 */
  it('不是对象时一个键都不写，缺席即跟随主题', () => {
    expect(normalizeFont(null)).toEqual({})
    expect('size' in normalizeFont({})).toBe(false)
  })

  /** 验证各项字体字段及多种字重写法。 */
  it('五个键逐个可配，字重收关键字也收数字', () => {
    expect(
      normalizeFont({
        family: ' Inter ',
        size: 14,
        weight: ' bold ',
        letterSpacing: 0,
        color: '#fff',
      }),
    ).toEqual({
      family: 'Inter',
      size: 14,
      weight: 'bold',
      letterSpacing: 0,
      color: '#fff',
    })
    expect(normalizeFont({ weight: 600 })).toEqual({ weight: 600 })
  })

  /** 验证无效字体属性保持缺席。 */
  it('取不到数或非正的字号不写出来，空串键也不写', () => {
    expect(normalizeFont({ size: 0 })).toEqual({})
    expect(normalizeFont({ size: 'x' })).toEqual({})
    expect(normalizeFont({ family: '  ', color: '', weight: '  ' })).toEqual({})
    expect(normalizeFont({ letterSpacing: 'x', weight: null })).toEqual({})
  })
})

/** 验证动画、过渡与文本描边归一化规则。 */
describe('动画与过渡', () => {
  /** 验证非对象输入返回空。 */
  it('不是对象就是没配', () => {
    expect(normalizeAnim(null)).toBeNull()
    expect(normalizeTransition('x')).toBeNull()
  })

  /** 验证未知动画类型与非正时长回退默认值。 */
  it('动画认不出的档回 none，时长非正回缺省', () => {
    expect(normalizeAnim({ kind: 'spin', durationMs: 0 })).toEqual({
      kind: 'none',
      durationMs: 1000,
    })
    expect(normalizeAnim({ kind: 'pulse', durationMs: 600 })).toEqual({
      kind: 'pulse',
      durationMs: 600,
    })
  })

  /** 验证过渡属性按白名单过滤且为空时返回空。 */
  it('过渡属性只收闭合六档，全丢光就是没配过渡', () => {
    expect(normalizeTransition({ props: ['width', 'color'] })).toBeNull()
    expect(normalizeTransition({})).toBeNull()
    expect(
      normalizeTransition({ props: ['opacity', 'opacity', 'left'] }),
    ).toEqual({ props: ['opacity'], durationMs: 180, easing: 'ease' })
  })

  /** 验证过渡时长与缓动函数保留。 */
  it('过渡时长与缓动可配', () => {
    expect(
      normalizeTransition({
        props: ['transform'],
        durationMs: 240,
        easing: ' linear ',
      }),
    ).toEqual({ props: ['transform'], durationMs: 240, easing: 'linear' })
  })

  /** 验证文本描边非对象返回空及默认值补全。 */
  it('描边字不是对象就是不描边', () => {
    expect(normalizeOutline(null)).toBeNull()
    expect(normalizeOutline({})).toEqual({ width: 1, color: 'currentColor' })
  })
})

/** 验证图标四种来源归一化规则。 */
describe('图标四来源', () => {
  /** 验证非法或未知图标来源回退为空档。 */
  it('不是对象与认不出的 kind 都回空档', () => {
    expect(normalizeIcoSrc(null)).toEqual({ kind: 'none' })
    expect(normalizeIcoSrc({ kind: 'emoji' })).toEqual({ kind: 'none' })
    expect(normalizeIcoSrc({ kind: 'none' })).toEqual({ kind: 'none' })
  })

  /** 验证名称与素材来源缺失有效值时回退为空档。 */
  it('name 与 asset 取不到值时回空档', () => {
    expect(normalizeIcoSrc({ kind: 'name', name: '  ' })).toEqual({
      kind: 'none',
    })
    expect(normalizeIcoSrc({ kind: 'name', name: ' zap ' })).toEqual({
      kind: 'name',
      name: 'zap',
    })
    expect(normalizeIcoSrc({ kind: 'asset' })).toEqual({ kind: 'none' })
    expect(normalizeIcoSrc({ kind: 'asset', ref: 'asset:9' })).toEqual({
      kind: 'asset',
      ref: 'asset:9',
    })
  })

  /** 验证内置 sprite 标识必须在允许名单内。 */
  it('sprite 的 id 必须在内置名单里，名单外的静默消失所以退空档', () => {
    expect(normalizeIcoSrc({ kind: 'sprite', id: 'ico-nope' })).toEqual({
      kind: 'none',
    })
    expect(normalizeIcoSrc({ kind: 'sprite', id: 'ico-hx' })).toEqual({
      kind: 'sprite',
      id: 'ico-hx',
    })
  })

  /** 验证手绘图标无有效笔画时回退空档及默认画框。 */
  it('draw 一笔都没有就回空档，viewBox 缺省 48', () => {
    expect(normalizeIcoSrc({ kind: 'draw', parts: [] })).toEqual({
      kind: 'none',
    })
    expect(
      normalizeIcoSrc({
        kind: 'draw',
        parts: [{ shape: { kind: 'path', d: 'M0 0' } }],
      }),
    ).toEqual({
      kind: 'draw',
      viewBox: [48, 48],
      parts: [
        {
          shape: { kind: 'path', d: 'M0 0' },
          fill: { kind: 'none' },
          strokes: [],
        },
      ],
    })
  })

  /** 验证手绘图标非正画框尺寸回退默认值。 */
  it('draw 的 viewBox 非正回缺省', () => {
    expect(
      normalizeIcoSrc({
        kind: 'draw',
        viewBox: [240, 0],
        parts: [{ shape: { kind: 'path', d: 'M0 0' } }],
      }),
    ).toMatchObject({ viewBox: [240, 48] })
  })

  /** 验证手绘图标过滤无效几何笔画。 */
  it('画不出几何的一笔整条丢弃，其余照留', () => {
    expect(
      normalizeDrawParts([
        null,
        { shape: { kind: 'rect', w: 0, h: 1 } },
        { shape: { kind: 'line' }, fill: { kind: 'color', color: 'red' } },
      ]),
    ).toEqual([
      {
        shape: { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 0 },
        fill: { kind: 'color', color: 'red' },
        strokes: [],
      },
    ])
  })
})

/** 验证文本五种来源归一化规则。 */
describe('文本五来源', () => {
  /** 验证非法或未知文本来源回退为空字面量。 */
  it('不是对象与认不出的 kind 都退成空字面量', () => {
    expect(normalizeTxtSrc(null)).toEqual({ kind: 'lit', text: '' })
    expect(normalizeTxtSrc({ kind: 'html' })).toEqual({ kind: 'lit', text: '' })
  })

  /** 验证字面量来源保留空白并把非字符串转为空串。 */
  it('字面量原样保留首尾空白，非字符串收成空串', () => {
    expect(normalizeTxtSrc({ kind: 'lit', text: ' kWh ' })).toEqual({
      kind: 'lit',
      text: ' kWh ',
    })
    expect(normalizeTxtSrc({ kind: 'lit', text: 5 })).toEqual({
      kind: 'lit',
      text: '',
    })
  })

  /** 验证槽位来源缺失有效槽键时回退为空字面量。 */
  it('取不到槽键的 slot 退成空字面量', () => {
    expect(normalizeTxtSrc({ kind: 'slot', slot: ' ' })).toEqual({
      kind: 'lit',
      text: '',
    })
    expect(normalizeTxtSrc({ kind: 'slot', slot: ' power ' })).toEqual({
      kind: 'slot',
      slot: 'power',
    })
  })

  /** 验证节点属性类文本来源不保留多余字段。 */
  it('label / id / badge 三档没有别的字段', () => {
    expect(normalizeTxtSrc({ kind: 'label' })).toEqual({ kind: 'label' })
    expect(normalizeTxtSrc({ kind: 'id' })).toEqual({ kind: 'id' })
    expect(normalizeTxtSrc({ kind: 'badge' })).toEqual({ kind: 'badge' })
  })
})

/** 验证图元浅补丁归一化规则。 */
describe('normalizePrimPatch', () => {
  /** 验证非对象输入返回空补丁。 */
  it('不是对象就是一份空补丁', () => {
    expect(normalizePrimPatch(null)).toEqual({})
  })

  /** 验证未显式提供的补丁字段不会自动补齐。 */
  it('没给的键一个都不许补出来', () => {
    const patch = normalizePrimPatch({ hidden: true })
    expect(patch).toEqual({ hidden: true })
    expect('opacity' in patch).toBe(false)
    expect('at' in patch).toBe(false)
  })

  /** 验证位姿相关补丁字段的归一化。 */
  it('位姿一组逐键收，显式的空值也算给过', () => {
    expect(
      normalizePrimPatch({
        at: { kind: 'anchor', anchor: 't' },
        size: { w: 10 },
        minWidth: 188,
        maxWidth: 'nope',
        z: 3,
        opacity: 2,
        rotate: -90,
        scale: 1.04,
        hidden: false,
      }),
    ).toEqual({
      at: { kind: 'anchor', anchor: 't', dx: 0, dy: 0 },
      size: { w: 10, h: 'auto' },
      minWidth: 188,
      maxWidth: null,
      z: 3,
      opacity: 1,
      rotate: -90,
      scale: 1.04,
      hidden: false,
    })
  })

  /** 验证补丁中的非正缩放值回退为 1。 */
  it('⚠ 补丁里的 scale 同样挡 0 与负数，落回缺省 1 而不是把这一键丢掉', () => {
    expect(normalizePrimPatch({ scale: 0 })).toEqual({ scale: 1 })
    expect(normalizePrimPatch({ scale: -2 })).toEqual({ scale: 1 })
    expect('scale' in normalizePrimPatch({ rotate: 3 })).toBe(false)
  })

  /** 验证条件与动效相关补丁字段的归一化。 */
  it('条件与动效一组逐键收', () => {
    expect(
      normalizePrimPatch({
        when: { kind: 'state', state: 'alarm' },
        anim: { kind: 'blink' },
        transition: { props: ['filter'] },
        transformOrigin: ' ',
        pointerEvents: 'none',
        keepUpright: true,
      }),
    ).toEqual({
      when: { kind: 'state', state: 'alarm' },
      anim: { kind: 'blink', durationMs: 1000 },
      transition: { props: ['filter'], durationMs: 180, easing: 'ease' },
      transformOrigin: '50% 50%',
      pointerEvents: 'none',
      keepUpright: true,
    })
  })

  /** 验证盒外观相关补丁字段的归一化。 */
  it('盒外观一组逐键收', () => {
    const patch = normalizePrimPatch({
      layout: { flow: 'none' },
      fills: [{ id: 'f', kind: 'solid', color: 'red' }],
      border: { width: 2 },
      radius: 'pill',
      shadows: [{ id: 'sh' }],
      backdropBlur: -1,
      clip: true,
      cursor: 'pointer',
    })
    expect(patch).toMatchObject({
      radius: 'pill',
      backdropBlur: 0,
      clip: true,
      cursor: 'pointer',
    })
    expect(patch.layout?.flow).toBe('none')
    expect(patch.fills).toHaveLength(1)
    expect(patch.border?.width).toBe(2)
    expect(patch.shadows).toHaveLength(1)
  })

  /** 验证矢量相关补丁字段的归一化及非法几何忽略规则。 */
  it('矢量一组逐键收，几何画不出来时当这一键没给过', () => {
    const patch = normalizePrimPatch({
      coord: 'px',
      shape: { kind: 'rect', w: 0, h: 1 },
      fill: { kind: 'color', color: 'red' },
      strokes: [{ id: 's', width: 3 }],
      gradients: [{ id: 'g', kind: 'linear' }],
      stretch: true,
    })
    expect('shape' in patch).toBe(false)
    expect(patch).toMatchObject({
      coord: 'px',
      fill: { kind: 'color', color: 'red' },
      stretch: true,
    })
    expect(patch.strokes).toHaveLength(1)
    expect(patch.gradients).toHaveLength(1)
  })

  /** 验证合法矢量几何补丁被保留。 */
  it('几何合法时 shape 照收', () => {
    expect(normalizePrimPatch({ shape: { kind: 'line' } })).toEqual({
      shape: { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 0 },
    })
  })

  /** 验证文本相关补丁字段的归一化。 */
  it('文本一组逐键收', () => {
    expect(
      normalizePrimPatch({
        color: 'red',
        font: { size: 12 },
        align: 'end',
        baseline: 'baseline',
        nowrap: true,
        ellipsis: true,
        titleAttr: true,
        outline: null,
      }),
    ).toEqual({
      color: 'red',
      font: { size: 12 },
      align: 'end',
      baseline: 'baseline',
      nowrap: true,
      ellipsis: true,
      titleAttr: true,
      outline: null,
    })
  })

  /** 验证补丁来源字段按合法种类分派归一化。 */
  it('src 按 kind 落在哪张名单里判是图标还是文本', () => {
    expect(normalizePrimPatch({ src: { kind: 'label' } })).toEqual({
      src: { kind: 'label' },
    })
    expect(
      normalizePrimPatch({ src: { kind: 'sprite', id: 'ico-tap' } }),
    ).toEqual({ src: { kind: 'sprite', id: 'ico-tap' } })
  })

  /** 验证未知来源字段被忽略。 */
  it('两张名单都认不出的 src 当这一键没给过', () => {
    expect('src' in normalizePrimPatch({ src: { kind: 'video' } })).toBe(false)
    expect('src' in normalizePrimPatch({ src: 'label' })).toBe(false)
  })
})

/** 验证文本图元行高字段归一化规则。 */
describe('txt 的行高', () => {
  /**
   * 归一化文本图元并返回行高值。
   * @param raw 待测试的原始行高输入
   */
  function lineHeightOf(raw: unknown): number | null {
    const prim = normalizePrim({ id: 't', kind: 'txt', lineHeight: raw }, 0)
    if (prim === null || prim.kind !== 'txt') throw new Error('夹具建不出图元')
    return prim.lineHeight
  }

  /** 验证缺席、非数字与非正行高回退为空。 */
  it('缺席、非数、非正数一律回 null（= 跟随主题）', () => {
    expect(lineHeightOf(undefined)).toBeNull()
    expect(lineHeightOf('tall')).toBeNull()
    expect(lineHeightOf(0)).toBeNull()
    expect(lineHeightOf(-1)).toBeNull()
  })

  /** 验证正数行高原样保留。 */
  it('正数原样留下，小数不取整', () => {
    expect(lineHeightOf(1)).toBe(1)
    expect(lineHeightOf(1.55)).toBe(1.55)
  })

  /** 验证补丁中的行高值归一化规则。 */
  it('补丁面上同样是一个键：给了才收，收下的非法值成 null', () => {
    expect(normalizePrimPatch({ lineHeight: 1.1 })).toEqual({ lineHeight: 1.1 })
    expect(normalizePrimPatch({ lineHeight: 0 })).toEqual({ lineHeight: null })
    expect('lineHeight' in normalizePrimPatch({})).toBe(false)
  })
})
