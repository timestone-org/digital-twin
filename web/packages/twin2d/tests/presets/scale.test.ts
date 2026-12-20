/**
 * @fileoverview 校验预置样式与出厂传感器药丸缩放变换中各属性的缩放与保持不变规则。
 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  twin2dSensorIdPrefix,
  twin2dSensorPill,
} from '../../src/presets/sensors'
import {
  TWIN_2D_PRESET_MIN_FONT_SIZE,
  TWIN_2D_PRESET_SCALE,
  twin2dScaleNodeStyle,
  twin2dShippedSensorPill,
} from '../../src/presets/scale'
import type {
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dVariant,
} from '../../src/types'
import type {
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dPrimPatch,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../../src/typesPrim'

const HALF = 0.5 // 测试用半数缩放系数

/**
 * 构造基础图元通用属性。
 * @param id 图元标识
 */
function baseOf(id: string): Twin2dPrimBase {
  return {
    id,
    at: { kind: 'flow' },
    size: { w: 40, h: 20 },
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
}

/**
 * 构造测试用容器图元。
 * @param id 图元标识
 * @param children 子图元列表
 */
function boxOf(id: string, children: readonly Twin2dPrim[]): Twin2dBoxPrim {
  return {
    ...baseOf(id),
    kind: 'box',
    layout: {
      flow: 'row',
      gap: 8,
      align: 'center',
      justify: 'start',
      wrap: false,
      pad: [2, 4, 6, 8],
    },
    fills: [],
    border: {
      width: 1.5,
      style: 'solid',
      color: 'red',
      sides: { top: true, right: true, bottom: true, left: true },
    },
    radius: 8,
    shadows: [],
    backdropBlur: 12,
    clip: false,
    cursor: 'default',
    children,
  }
}

/**
 * 构造测试用矢量图元。
 * @param id 图元标识
 * @param coord 几何坐标系档位
 */
function vecOf(id: string, coord: Twin2dVecPrim['coord']): Twin2dVecPrim {
  return {
    ...baseOf(id),
    kind: 'vec',
    coord,
    shape: { kind: 'rect', x: 10, y: 20, w: 30, h: 40, rx: 6 },
    fill: { kind: 'none' },
    strokes: [
      {
        id: 'ink',
        width: 1.2,
        color: 'red',
        dash: [6, 4],
        cap: 'butt',
        join: 'miter',
        opacity: 1,
        nonScaling: true,
      },
    ],
    gradients: [
      {
        kind: 'linear',
        id: 'grad',
        x1: 0,
        y1: 0,
        x2: 1,
        y2: 1,
        stops: [{ id: 'a', color: 'red', at: 0.5 }],
      },
    ],
    stretch: true,
  }
}

/**
 * 构造测试用文本图元。
 * @param id 图元标识
 */
function txtOf(id: string): Twin2dTxtPrim {
  return {
    ...baseOf(id),
    kind: 'txt',
    src: { kind: 'label' },
    font: { size: 32, letterSpacing: 0.5, weight: 600, color: 'red' },
    lineHeight: 1.55,
    align: 'start',
    baseline: 'auto',
    nowrap: false,
    ellipsis: false,
    titleAttr: false,
    shadows: [
      {
        id: 'glow',
        inset: false,
        x: 2,
        y: 4,
        blur: 6,
        spread: 8,
        color: 'red',
      },
    ],
    outline: { width: 3, color: 'red' },
  }
}

/**
 * 构造测试用图标图元。
 * @param id 图元标识
 */
function icoOf(id: string): Twin2dIcoPrim {
  return {
    ...baseOf(id),
    kind: 'ico',
    src: {
      kind: 'draw',
      viewBox: [24, 24],
      parts: [
        {
          shape: { kind: 'line', x1: 0, y1: 0, x2: 24, y2: 24 },
          fill: { kind: 'none' },
          strokes: [],
        },
      ],
    },
    color: 'red',
  }
}

/**
 * 构造包含指定图元、端口与变体的测试节点样式。
 * @param spec 样式覆盖参数
 */
function styleOf(spec: {
  prims: readonly Twin2dPrim[]
  ports?: readonly Twin2dPort[]
  variants?: readonly Twin2dVariant[]
}): Twin2dNodeStyle {
  return {
    id: 'probe',
    name: '试件',
    category: 'probe',
    accent: 'red',
    defaultStatus: 'online',
    size: { w: 224, h: 126 },
    outline: { kind: 'round', r: 10 },
    prims: spec.prims,
    ports: spec.ports ?? [],
    slots: [],
    variants: spec.variants ?? [],
  }
}

/**
 * 对单个图元执行半数缩放并返回结果图元。
 * @param prim 待缩放的图元
 */
function scaledPrim(prim: Twin2dPrim): Twin2dPrim {
  const [first] = twin2dScaleNodeStyle(styleOf({ prims: [prim] }), HALF).prims
  if (first === undefined) throw new Error('图元被整枝丢了')
  return first
}

/**
 * 对容器图元执行半数缩放并返回结果。
 * @param prim 待缩放的容器图元
 */
function scaledBox(prim: Twin2dBoxPrim): Twin2dBoxPrim {
  const out = scaledPrim(prim)
  if (out.kind !== 'box') throw new Error('kind 被换掉了')
  return out
}

/**
 * 对矢量图元执行半数缩放并返回结果。
 * @param prim 待缩放的矢量图元
 */
function scaledVec(prim: Twin2dVecPrim): Twin2dVecPrim {
  const out = scaledPrim(prim)
  if (out.kind !== 'vec') throw new Error('kind 被换掉了')
  return out
}

/**
 * 对文本图元执行半数缩放并返回结果。
 * @param prim 待缩放的文本图元
 */
function scaledTxt(prim: Twin2dTxtPrim): Twin2dTxtPrim {
  const out = scaledPrim(prim)
  if (out.kind !== 'txt') throw new Error('kind 被换掉了')
  return out
}

/**
 * 构造针对矢量图元的单条变体定义。
 * @param patch 图元补丁
 */
function variantOf(patch: Twin2dPrimPatch): Twin2dVariant {
  return {
    id: 'probe-variant',
    when: { kind: 'state', state: 'hover' },
    patch: { vec: patch },
    rootPatch: {},
  }
}

/**
 * 对指定坐标系下矢量图元的变体补丁执行半数缩放。
 * @param patch 待缩放的图元补丁
 * @param coord 目标矢量图元的坐标系档位
 */
function scaledPatch(
  patch: Twin2dPrimPatch,
  coord: Twin2dVecPrim['coord'] = 'px',
): Twin2dPrimPatch {
  const style = styleOf({
    prims: [vecOf('vec', coord)],
    variants: [variantOf(patch)],
  })
  const [variant] = twin2dScaleNodeStyle(style, HALF).variants
  return variant?.patch['vec'] ?? {}
}

/** 验证节点样式顶层尺寸、外缘轮廓与纯函数不变性。 */
describe('样式那一层', () => {
  /** 验证缩放后节点盒宽高取整为整数。 */
  it('节点盒缩完取整——留了小数，归一化那一步会把它改回去', () => {
    const style = twin2dScaleNodeStyle(styleOf({ prims: [] }), 0.75)

    expect(style.size).toEqual({ w: 168, h: 95 })
  })

  /** 验证极小缩放比下节点盒宽高下限为 1。 */
  it('缩到 0 的节点盒兜到 1：宽 0 的盒整块塌掉且不报错', () => {
    const style = twin2dScaleNodeStyle(styleOf({ prims: [] }), 0.001)

    expect(style.size).toEqual({ w: 1, h: 1 })
  })

  /** 验证样式外缘圆角半径按缩放系数同步缩小。 */
  it('外缘半径跟着缩：不缩的话线头接在缩过的符号外面', () => {
    expect(twin2dScaleNodeStyle(styleOf({ prims: [] }), HALF).outline).toEqual({
      kind: 'round',
      r: 5,
    })
  })

  /** 验证缩放操作不会修改输入节点样式对象。 */
  it('是纯函数：原样式一格不动', () => {
    const style = styleOf({ prims: [boxOf('frame', [txtOf('title')])] })
    const before = structuredClone(style)

    twin2dScaleNodeStyle(style, HALF)

    expect(style).toEqual(before)
  })
})

/** 验证图元尺寸与各类定位方式的缩放规则。 */
describe('长度与摆位', () => {
  /** 验证仅数值长度参与缩放而字符串尺寸保持不变。 */
  it('裸数缩，百分比 / em / auto 三种串形一格不动', () => {
    const prim: Twin2dTxtPrim = {
      ...txtOf('t'),
      size: { w: '50%', h: 'auto' },
      minWidth: 18,
      maxWidth: '1em',
    }
    const out = scaledTxt(prim)

    expect(out.size).toEqual({ w: '50%', h: 'auto' })
    expect([out.minWidth, out.maxWidth]).toEqual([9, '1em'])
  })

  /** 验证流式定位配置在缩放后保持不变。 */
  it('flow 一档没有长度，原样出', () => {
    expect(scaledTxt(txtOf('t')).at).toEqual({ kind: 'flow' })
  })

  /** 验证填充定位仅缩放数值内缩而保留字符串值。 */
  it('fill 一档的四向内缩逐项过，串形那两项留着', () => {
    const prim: Twin2dTxtPrim = {
      ...txtOf('t'),
      at: { kind: 'fill', inset: [0, '14%', 8, 'auto'] },
    }

    expect(scaledTxt(prim).at).toEqual({
      kind: 'fill',
      inset: [0, '14%', 4, 'auto'],
    })
  })

  /** 验证绝对定位仅缩放数值边距而保留位移表达式。 */
  it('abs 一档缩四边、不动 tx / ty', () => {
    const prim: Twin2dTxtPrim = {
      ...txtOf('t'),
      at: {
        kind: 'abs',
        left: '50%',
        right: null,
        top: null,
        bottom: -5,
        tx: '-50%',
        ty: 'calc(-100% - 4px)',
      },
    }

    expect(scaledTxt(prim).at).toEqual({
      kind: 'abs',
      left: '50%',
      right: null,
      top: null,
      bottom: -2.5,
      tx: '-50%',
      ty: 'calc(-100% - 4px)',
    })
  })

  /** 验证锚点定位缩放双轴偏移量并保留锚点名。 */
  it('anchor 一档缩两轴推移，档名不动', () => {
    const prim: Twin2dTxtPrim = {
      ...txtOf('t'),
      at: { kind: 'anchor', anchor: 't', dx: 6, dy: -8 },
    }

    expect(scaledTxt(prim).at).toEqual({
      kind: 'anchor',
      anchor: 't',
      dx: 3,
      dy: -4,
    })
  })

  /** 验证周长定位缩放间距与偏移量并保留归一化周长参数。 */
  it('perim 一档缩 gap 与两轴推移，周长参数 t 一格不动', () => {
    const prim: Twin2dTxtPrim = {
      ...txtOf('t'),
      at: { kind: 'perim', t: 0.625, gap: 10, dx: 4, dy: 2 },
    }

    expect(scaledTxt(prim).at).toEqual({
      kind: 'perim',
      t: 0.625,
      gap: 5,
      dx: 2,
      dy: 1,
    })
  })
})

/** 验证容器图元布局、圆角、边框、阴影、填充与子树的缩放规则。 */
describe('box 一档', () => {
  /** 验证容器布局的间距与四向内边距按比例缩放。 */
  it('排布的 gap 与四向内边距跟着缩', () => {
    const out = scaledBox(boxOf('frame', []))

    expect(out.layout.gap).toBe(4)
    expect(out.layout.pad).toEqual([1, 2, 3, 4])
  })

  /** 验证统一圆角、胶囊关键字与四角圆角数组的缩放处理。 */
  it('圆角三形：数缩、pill 是规则不是长度、四角分给的逐角缩', () => {
    const one = scaledBox(boxOf('a', [])).radius
    const pill = scaledBox({ ...boxOf('b', []), radius: 'pill' }).radius
    const four = scaledBox({
      ...boxOf('c', []),
      radius: [2, 4, 6, 8],
    }).radius

    expect([one, pill, four]).toEqual([4, 'pill', [1, 2, 3, 4]])
  })

  /** 验证容器边框宽度在缩放后保持不变。 */
  it('边框线宽不缩', () => {
    expect(scaledBox(boxOf('frame', [])).border.width).toBe(1.5)
  })

  /** 验证容器阴影几何参数与背景模糊半径按比例缩放。 */
  it('阴影四项与背景模糊跟着缩', () => {
    const prim: Twin2dBoxPrim = {
      ...boxOf('frame', []),
      shadows: [
        {
          id: 'glow',
          inset: true,
          x: 2,
          y: 4,
          blur: 16,
          spread: 8,
          color: 'red',
        },
      ],
    }
    const out = scaledBox(prim)

    expect(out.shadows).toEqual([
      { id: 'glow', inset: true, x: 1, y: 2, blur: 8, spread: 4, color: 'red' },
    ])
    expect(out.backdropBlur).toBe(6)
  })

  /** 验证仅重复条纹填充的线宽与间隔参与缩放。 */
  it('填充只有 repeat 一档带长度，另外四档一格不动', () => {
    const prim: Twin2dBoxPrim = {
      ...boxOf('frame', []),
      fills: [
        { kind: 'solid', id: 's', color: 'red', opacity: 1 },
        {
          kind: 'linear',
          id: 'l',
          angle: 150,
          stops: [{ id: 'a', color: 'red', at: 0.5 }],
          opacity: 1,
        },
        {
          kind: 'radial',
          id: 'r',
          cx: 0.25,
          cy: 0,
          r: 1,
          stops: [{ id: 'a', color: 'red', at: 0.54 }],
          opacity: 1,
        },
        {
          kind: 'repeat',
          id: 'p',
          angle: 90,
          color: 'red',
          width: 2,
          gap: 18,
          opacity: 1,
        },
        { kind: 'image', id: 'i', ref: 'asset:x', fit: 'cover', opacity: 1 },
      ],
    }
    const out = scaledBox(prim)

    expect(out.fills.slice(0, 3)).toEqual(prim.fills.slice(0, 3))
    expect(out.fills[3]).toEqual({ ...prim.fills[3], width: 1, gap: 9 })
    expect(out.fills[4]).toEqual(prim.fills[4])
  })

  /** 验证缩放操作会递归处理容器的子图元树。 */
  it('整棵子树递归下去，不是只缩最外一层', () => {
    const out = scaledBox(boxOf('frame', [boxOf('body', [txtOf('title')])]))
    const body = out.children[0]
    const title = body?.kind === 'box' ? body.children[0] : undefined

    expect(body?.kind === 'box' ? body.layout.gap : null).toBe(4)
    expect(title?.kind === 'txt' ? title.font.size : null).toBe(16)
  })
})

/** 验证矢量图元几何、描边与局部渐变的缩放规则。 */
describe('vec 一档', () => {
  /** 验证像素坐标系下各类矢量几何的缩放与路径保留行为。 */
  it('px 档五种几何：四种逐数缩，path 的 d 是一段串故原样出', () => {
    const rect = scaledVec(vecOf('v', 'px')).shape
    const ellipse = scaledVec({
      ...vecOf('v', 'px'),
      shape: { kind: 'ellipse', cx: 10, cy: 63, rx: 10, ry: 63 },
    }).shape
    const line = scaledVec({
      ...vecOf('v', 'px'),
      shape: { kind: 'line', x1: 14, y1: 60, x2: 210, y2: 60 },
    }).shape
    const poly = scaledVec({
      ...vecOf('v', 'px'),
      shape: {
        kind: 'poly',
        points: [
          [8, 0],
          [8, 8],
        ],
        closed: false,
      },
    }).shape
    const path = scaledVec({
      ...vecOf('v', 'px'),
      shape: { kind: 'path', d: 'M0 0 L24 24' },
    }).shape

    expect(rect).toEqual({ kind: 'rect', x: 5, y: 10, w: 15, h: 20, rx: 3 })
    expect(ellipse).toEqual({
      kind: 'ellipse',
      cx: 5,
      cy: 31.5,
      rx: 5,
      ry: 31.5,
    })
    expect(line).toEqual({ kind: 'line', x1: 7, y1: 30, x2: 105, y2: 30 })
    expect(poly).toEqual({
      kind: 'poly',
      points: [
        [4, 0],
        [4, 4],
      ],
      closed: false,
    })
    expect(path).toEqual({ kind: 'path', d: 'M0 0 L24 24' })
  })

  /** 验证归一化坐标系下的矢量几何保持不变。 */
  it('unit 档的几何一格不动', () => {
    expect(scaledVec(vecOf('v', 'unit')).shape).toEqual({
      kind: 'rect',
      x: 10,
      y: 20,
      w: 30,
      h: 40,
      rx: 6,
    })
  })

  /** 验证矢量描边仅缩放虚线数组并保留线宽与非缩放标志。 */
  it('描边只缩虚线段长，线宽与 nonScaling 不动', () => {
    const [pass] = scaledVec(vecOf('v', 'px')).strokes

    expect([pass?.width, pass?.dash, pass?.nonScaling]).toEqual([
      1.2,
      [3, 2],
      true,
    ])
  })

  /** 验证矢量局部渐变坐标在缩放后保持不变。 */
  it('局部渐变的坐标一格不动', () => {
    expect(scaledVec(vecOf('v', 'px')).gradients).toEqual(
      vecOf('v', 'px').gradients,
    )
  })
})

/** 验证图标与文本图元各属性的缩放规则。 */
describe('ico 与 txt 两档', () => {
  /** 验证图标仅缩放基础尺寸而保留矢量源定义。 */
  it('ico 只缩基类那几项，draw 一档的 viewBox 与笔画一格不动', () => {
    const prim: Twin2dIcoPrim = { ...icoOf('i'), size: { w: 26, h: 26 } }
    const out = scaledPrim(prim)

    expect(out.size).toEqual({ w: 13, h: 13 })
    expect(out.kind === 'ico' ? out.src : null).toEqual(icoOf('i').src)
  })

  /** 验证字号与字距参与缩放而行高与文字描边宽保持不变。 */
  it('字号缩、字距缩，行高是倍数故不动，描边字的线宽同描边规矩不动', () => {
    const out = scaledTxt(txtOf('t'))

    expect(out.font.size).toBe(16)
    expect(out.font.letterSpacing).toBe(0.25)
    expect(out.lineHeight).toBe(1.55)
    expect(out.outline).toEqual({ width: 3, color: 'red' })
  })

  /** 验证字号缩放受最小字号下限约束且不放大原本更小的字号。 */
  it('字号缩到地板为止，本就小于地板的原样留着', () => {
    const floored = scaledTxt({ ...txtOf('t'), font: { size: 15 } })
    const tiny = scaledTxt({ ...txtOf('t'), font: { size: 8 } })

    expect(floored.font.size).toBe(TWIN_2D_PRESET_MIN_FONT_SIZE)
    expect(tiny.font.size).toBe(8)
  })

  /** 验证字体对象中未声明的可选字段不会被补全。 */
  it('字体的缺席键不补', () => {
    const out = scaledTxt({ ...txtOf('t'), font: { color: 'red' } })

    expect(out.font).toEqual({ color: 'red' })
  })

  /** 验证文本阴影几何参数按比例缩放。 */
  it('字晕跟着缩', () => {
    expect(scaledTxt(txtOf('t')).shadows).toEqual([
      {
        id: 'glow',
        inset: false,
        x: 1,
        y: 2,
        blur: 3,
        spread: 4,
        color: 'red',
      },
    ])
  })
})

/** 验证变体图元补丁与根节点补丁的缩放规则。 */
describe('变体补丁', () => {
  /** 验证补丁中未出现的字段在缩放后不会新增。 */
  it('缺席的键一个都不补出来', () => {
    expect(scaledPatch({ opacity: 0.5 })).toEqual({ opacity: 0.5 })
  })

  /** 验证补丁中的定位、尺寸与宽度上下限字段缩放规则。 */
  it('基类那四项：给了才缩，null 是「不设限」故留着', () => {
    const out = scaledPatch({
      at: { kind: 'anchor', anchor: 'b', dx: 4, dy: 4 },
      size: { w: 40, h: 'auto' },
      minWidth: 18,
      maxWidth: null,
    })

    expect(out).toEqual({
      at: { kind: 'anchor', anchor: 'b', dx: 2, dy: 2 },
      size: { w: 20, h: 'auto' },
      minWidth: 9,
      maxWidth: null,
    })
  })

  /** 验证补丁中的容器布局、填充、圆角、阴影与模糊半径缩放。 */
  it('box 那五项：排布、填充、圆角、阴影与背景模糊', () => {
    const out = scaledPatch({
      layout: {
        flow: 'col',
        gap: 8,
        align: 'center',
        justify: 'center',
        wrap: false,
        pad: [2, 2, 2, 2],
      },
      fills: [
        {
          kind: 'repeat',
          id: 'p',
          angle: 90,
          color: 'red',
          width: 2,
          gap: 18,
          opacity: 1,
        },
      ],
      radius: 8,
      shadows: [
        {
          id: 'g',
          inset: false,
          x: 0,
          y: 8,
          blur: 18,
          spread: 0,
          color: 'red',
        },
      ],
      backdropBlur: 12,
    })

    expect(out.layout?.gap).toBe(4)
    expect(out.layout?.pad).toEqual([1, 1, 1, 1])
    expect(out.fills?.[0]).toEqual({
      kind: 'repeat',
      id: 'p',
      angle: 90,
      color: 'red',
      width: 1,
      gap: 9,
      opacity: 1,
    })
    expect([out.radius, out.backdropBlur]).toEqual([4, 6])
    expect(out.shadows?.[0]?.y).toBe(4)
  })

  /** 验证补丁中的描边虚线数组与字体字号缩放。 */
  it('描边补丁只缩虚线段长；字体补丁按字体那一套走', () => {
    const out = scaledPatch({
      strokes: [
        {
          id: 'ink',
          width: 2.5,
          color: 'red',
          dash: [8],
          cap: 'round',
          join: 'miter',
          opacity: 1,
          nonScaling: true,
        },
      ],
      font: { size: 30 },
    })

    expect([out.strokes?.[0]?.width, out.strokes?.[0]?.dash]).toEqual([
      2.5,
      [4],
    ])
    expect(out.font?.size).toBe(15)
  })

  /** 验证几何补丁依据目标矢量图元的坐标系决定是否缩放。 */
  it('几何补丁按被补丁那一枚的坐标档判缩不缩', () => {
    const shape = { kind: 'rect', x: 10, y: 0, w: 204, h: 126, rx: 0 } as const
    const onPx = scaledPatch({ shape }, 'px')
    const onUnit = scaledPatch({ shape }, 'unit')

    expect(onPx.shape).toEqual({
      kind: 'rect',
      x: 5,
      y: 0,
      w: 102,
      h: 63,
      rx: 0,
    })
    expect(onUnit.shape).toEqual(shape)
  })

  /** 验证补丁显式声明坐标系时优先按补丁坐标系判定。 */
  it('补丁自己声明了坐标档就以它为准', () => {
    const shape = { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 } as const
    const out = scaledPatch({ coord: 'unit', shape }, 'px')

    expect(out.shape).toEqual(shape)
  })

  /** 验证根节点补丁仅缩放抬升与阴影而保留等比缩放倍数。 */
  it('节点根覆盖只缩抬升与阴影，等比缩放倍数一格不动', () => {
    const style = styleOf({
      prims: [],
      variants: [
        {
          id: 'hover',
          when: { kind: 'state', state: 'hover' },
          patch: {},
          rootPatch: {
            lift: 3,
            scale: 1.025,
            z: 30,
            shadows: [
              {
                id: 'halo',
                inset: false,
                x: 0,
                y: 0,
                blur: 8,
                spread: 2,
                color: 'red',
              },
            ],
          },
        },
      ],
    })
    const [variant] = twin2dScaleNodeStyle(style, HALF).variants

    expect(variant?.rootPatch).toEqual({
      lift: 1.5,
      scale: 1.025,
      z: 30,
      shadows: [
        {
          id: 'halo',
          inset: false,
          x: 0,
          y: 0,
          blur: 4,
          spread: 1,
          color: 'red',
        },
      ],
    })
  })
})

/** 验证端口定位与引脚符号在缩放下的行为。 */
describe('端口', () => {
  const port: Twin2dPort = {
    id: 'l',
    name: 'L',
    at: { kind: 'perim', t: 0.875 },
    dir: 'both',
    side: 'left',
    showName: false,
    marker: null,
  }

  /** 验证端口周长与坐标定位在缩放后保持不变。 */
  it('落点与无引脚符号的端口一格不动', () => {
    const xy: Twin2dPort = { ...port, at: { kind: 'xy', x: 0.5, y: 0.25 } }
    const out = twin2dScaleNodeStyle(
      styleOf({ prims: [], ports: [port, xy] }),
      HALF,
    )

    expect(out.ports[0]).toEqual(port)
    expect(out.ports[1]).toEqual(xy)
  })

  /** 验证端口引脚符号缩放长度与虚线数组并保留归一化几何与线宽。 */
  it('引脚符号伸出长度跟着缩，unit 归一化几何与线宽不二次缩放', () => {
    const withMarker: Twin2dPort = {
      ...port,
      marker: {
        shape: { kind: 'line', x1: 0, y1: 0.5, x2: 1, y2: 0.5 },
        strokes: [
          {
            id: 'ink',
            width: 1.4,
            color: 'red',
            dash: [4, 2],
            cap: 'butt',
            join: 'miter',
            opacity: 1,
            nonScaling: false,
          },
        ],
        fill: { kind: 'none' },
        length: 8,
      },
    }
    const out = twin2dScaleNodeStyle(
      styleOf({ prims: [], ports: [withMarker] }),
      HALF,
    )

    expect(out.ports[0]?.marker?.shape).toEqual({
      kind: 'line',
      x1: 0,
      y1: 0.5,
      x2: 1,
      y2: 0.5,
    })
    expect(out.ports[0]?.marker?.length).toBe(4)
    expect(out.ports[0]?.marker?.strokes[0]?.width).toBe(1.4)
    expect(out.ports[0]?.marker?.strokes[0]?.dash).toEqual([2, 1])
  })
})

/** 验证出厂尺度传感器药丸相对参考尺度的缩放结果与一致性。 */
describe('出厂尺度的传感器药丸', () => {
  const TT = TWIN_2D_SENSOR_DEFS[0]

  /** 构造出厂尺度的温度传感器药丸。 */
  function shipped(): Twin2dBoxPrim {
    if (TT === undefined) throw new Error('预置传感器表是空的')
    return twin2dShippedSensorPill(TT, TWIN_2D_SENSOR_DEFAULT_AT, 'sensor-tt')
  }

  /** 构造参考尺度的温度传感器药丸。 */
  function reference(): Twin2dBoxPrim {
    if (TT === undefined) throw new Error('预置传感器表是空的')
    return twin2dSensorPill(TT, TWIN_2D_SENSOR_DEFAULT_AT, 'sensor-tt')
  }

  /** 验证出厂传感器药丸保留图元标识与子图元结构。 */
  it('图元 id 与结构一格不动：勾选框按 id 认药丸', () => {
    if (TT === undefined) throw new Error('预置传感器表是空的')
    const pill = shipped()

    expect(pill.id).toBe(`${twin2dSensorIdPrefix(TT)}-pill`)
    expect(pill.children.map((one) => one.id)).toEqual(
      reference().children.map((one) => one.id),
    )
  })

  /** 验证出厂传感器药丸三片文字受最小字号下限约束。 */
  it('三片字号 16 / 16 / 12.48 → 12 / 12 / 12', () => {
    const sizes = shipped().children.map((one) =>
      one.kind === 'txt' ? one.font.size : null,
    )

    expect(
      reference().children.map((one) =>
        one.kind === 'txt' ? one.font.size : null,
      ),
    ).toEqual([16, 16, 12.48])
    expect(sizes).toEqual([
      TWIN_2D_PRESET_MIN_FONT_SIZE,
      TWIN_2D_PRESET_MIN_FONT_SIZE,
      TWIN_2D_PRESET_MIN_FONT_SIZE,
    ])
  })

  /** 验证出厂传感器药丸间距、内边距与阴影半径按比例缩放。 */
  it('排布与字晕按比例缩：gap 4.48→3.36、pad 8→6、外发光 6→4.5', () => {
    const pill = shipped()
    const glow = pill.shadows[0]

    expect(pill.layout.gap).toBe(3.36)
    expect(pill.layout.pad).toEqual([1.44, 6, 1.44, 6])
    expect(glow?.blur).toBe(4.5)
  })

  /** 验证出厂传感器药丸保持描边宽度与胶囊圆角不变。 */
  it('描边宽不缩，圆角仍是 pill', () => {
    expect(shipped().border.width).toBe(reference().border.width)
    expect(shipped().border.width).toBe(1)
    expect(shipped().radius).toBe('pill')
  })

  /** 验证出厂传感器药丸原样保留调用方传入的定位参数。 */
  it('落点原样带回，一格都不缩', () => {
    if (TT === undefined) throw new Error('预置传感器表是空的')
    const at: Twin2dPrimBase['at'] = {
      kind: 'anchor',
      anchor: 'r',
      dx: 84,
      dy: -15,
    }

    expect(twin2dShippedSensorPill(TT, at, 'sensor-tt').at).toEqual(at)
  })

  /** 验证生成出厂药丸不会影响参考尺度药丸结果。 */
  it('参考那一支一格不动——§7.8 那份逐像素谱锁的就是它', () => {
    const before = structuredClone(reference())

    shipped()

    expect(reference()).toEqual(before)
  })

  /** 验证出厂药丸结果与对参考药丸执行出厂缩放的结果一致。 */
  it('就是参考那一枚过一道出厂缩放，没有第二套算术', () => {
    if (TT === undefined) throw new Error('预置传感器表是空的')
    const style = styleOf({ prims: [reference()] })
    const [scaled] = twin2dScaleNodeStyle(style, TWIN_2D_PRESET_SCALE).prims

    expect(shipped()).toEqual(scaled)
  })
})
