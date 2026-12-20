/**
 * @fileoverview 盒图元绘制测试，验证布局、多层填充、素材底图、边框、圆角、阴影、特效与基类合成。
 */
import { afterEach, describe, expect, it } from 'vitest'

import { __resetTwin2dAssets, configureTwin2dAssets } from '../src/assets'

import { paintBox } from '../src/paintBox'
import { TWIN_2D_BOX_CONSTANTS } from '../src/paintCommon'
import type { Twin2dPaintCtx } from '../src/paintCommon'
import type { Twin2dNode } from '../src/types'
import type {
  Twin2dAlign,
  Twin2dBackgroundFit,
  Twin2dJustify,
} from '../src/kinds'
import type {
  Twin2dBoxPrim,
  Twin2dFill,
  Twin2dGradientStop,
} from '../src/typesPrim'

// 基础节点夹具
const NODE: Twin2dNode = {
  id: 'n1',
  styleId: 's1',
  x: 100,
  y: 50,
  w: 200,
  h: 120,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '换热站',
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

// 默认绘制上下文夹具
const CTX: Twin2dPaintCtx = {
  node: NODE,
  boxW: 200,
  boxH: 120,
  idPrefix: 't2-1',
}

// 基础盒图元夹具
const BASE_PRIM: Twin2dBoxPrim = {
  id: 'frame',
  kind: 'box',
  at: { kind: 'flow' },
  size: { w: 34, h: 34 },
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
  pointerEvents: 'auto',
  keepUpright: false,
  layout: {
    flow: 'row',
    gap: 8,
    align: 'center',
    justify: 'start',
    wrap: false,
    pad: [6, 10, 6, 10],
  },
  fills: [],
  border: {
    width: 1.5,
    style: 'solid',
    color: 'var(--t2-accent)',
    sides: { top: true, right: true, bottom: true, left: true },
  },
  radius: 8,
  shadows: [],
  backdropBlur: 0,
  clip: false,
  cursor: 'default',
  children: [],
}

/**
 * 基于基础夹具构造盒图元。
 * @param patch 需要覆盖的图元字段
 */
function prim(patch: Partial<Twin2dBoxPrim>): Twin2dBoxPrim {
  return { ...BASE_PRIM, ...patch }
}

/**
 * 计算指定盒图元覆盖配置生成的样式对象。
 * @param patch 需要覆盖的图元字段
 */
function styleOf(patch: Partial<Twin2dBoxPrim>): Record<string, string> {
  return paintBox(prim(patch), CTX).style
}

/**
 * 构造渐变色标夹具。
 * @param id 色标标识
 * @param color 色标颜色
 * @param at 色标位置
 */
function stop(id: string, color: string, at: number): Twin2dGradientStop {
  return { id, color, at }
}

// 双色标夹具
const TWO_STOPS: readonly Twin2dGradientStop[] = [
  stop('a', 'var(--t2-fill-a)', 0),
  stop('b', 'var(--t2-fill-b)', 1),
]

/**
 * 构造纯色填充层夹具。
 * @param id 填充层标识
 * @param color 填充颜色
 * @param opacity 不透明度
 */
function solidFill(id: string, color: string, opacity = 1): Twin2dFill {
  return { kind: 'solid', id, color, opacity }
}

/** 验证盒图元布局相关样式输出。 */
describe('paintBox 的排布六项', () => {
  /** 验证行列布局的显示模式与主轴方向。 */
  it('row 与 col 各自的 display 与主轴', () => {
    expect(styleOf({})['display']).toBe('flex')
    expect(styleOf({})['flex-direction']).toBe('row')
    const col = styleOf({ layout: { ...BASE_PRIM.layout, flow: 'col' } })
    expect(col['flex-direction']).toBe('column')
  })

  /** 验证无流布局输出居中网格且不生成弹性属性。 */
  it('none 一档是居中的 grid，不产 align/justify/flex-wrap', () => {
    const style = styleOf({ layout: { ...BASE_PRIM.layout, flow: 'none' } })
    expect(style['display']).toBe('grid')
    expect(style['place-items']).toBe('center')
    expect(style['align-items']).toBeUndefined()
    expect(style['justify-content']).toBeUndefined()
    expect(style['flex-wrap']).toBeUndefined()
  })

  /** 验证间距与四向内边距按文档顺序输出。 */
  it('gap 与四元组 pad 按 t/r/b/l 的文档序直出', () => {
    const style = styleOf({})
    expect(style['gap']).toBe('8px')
    expect(style['padding']).toBe('6px 10px 6px 10px')
  })

  /** 验证交叉轴对齐五档取值映射。 */
  it('align 五档逐档落到 align-items', () => {
    const expected: Record<Twin2dAlign, string> = {
      start: 'flex-start',
      center: 'center',
      end: 'flex-end',
      baseline: 'baseline',
      stretch: 'stretch',
    }
    for (const [align, css] of Object.entries(expected)) {
      const style = styleOf({
        layout: { ...BASE_PRIM.layout, align: align as Twin2dAlign },
      })
      expect(style['align-items']).toBe(css)
    }
  })

  /** 验证主轴对齐五档取值映射。 */
  it('justify 五档逐档落到 justify-content', () => {
    const expected: Record<Twin2dJustify, string> = {
      start: 'flex-start',
      center: 'center',
      end: 'flex-end',
      between: 'space-between',
      around: 'space-around',
    }
    for (const [justify, css] of Object.entries(expected)) {
      const style = styleOf({
        layout: { ...BASE_PRIM.layout, justify: justify as Twin2dJustify },
      })
      expect(style['justify-content']).toBe(css)
    }
  })

  /** 验证换行开关在开启和关闭时均输出声明。 */
  it('wrap 两档都产声明：不产的那一档会继承外层的折行', () => {
    expect(styleOf({})['flex-wrap']).toBe('nowrap')
    const wrapped = styleOf({ layout: { ...BASE_PRIM.layout, wrap: true } })
    expect(wrapped['flex-wrap']).toBe('wrap')
  })
})

/** 验证多层背景填充的样式合成。 */
describe('paintBox 的多层填充', () => {
  /** 验证空填充列表不输出背景声明。 */
  it('空 fills 一条 background 都不产，不是产空串', () => {
    expect('background' in styleOf({})).toBe(false)
  })

  /** 验证多层填充按倒序输出以匹配层叠顺序。 */
  it('多层的叠序反过来：文档从下往上，CSS 先写的在上面', () => {
    const style = styleOf({
      fills: [solidFill('bottom', '#001'), solidFill('top', '#fff')],
    })
    expect(style['background']).toBe(
      'linear-gradient(#fff, #fff), linear-gradient(#001, #001)',
    )
  })

  /** 验证纯色填充输出为等色渐变层。 */
  it('solid 写成渐变：简写里只有最后一层能是颜色', () => {
    expect(styleOf({ fills: [solidFill('s', '#001')] })['background']).toBe(
      'linear-gradient(#001, #001)',
    )
  })

  /** 验证填充层透明度混入颜色而不影响子节点。 */
  it('逐层 opacity 折进颜色，不另开一条 opacity 把子树一起变淡', () => {
    const style = styleOf({ fills: [solidFill('s', '#001', 0.45)] })
    const mixed = 'color-mix(in srgb, #001 45%, transparent)'
    expect(style['background']).toBe(`linear-gradient(${mixed}, ${mixed})`)
  })

  /** 验证线性渐变输出角度与色标百分比。 */
  it('linear 出角度与色标位置', () => {
    const style = styleOf({
      fills: [
        { kind: 'linear', id: 'g', angle: 150, stops: TWO_STOPS, opacity: 1 },
      ],
    })
    expect(style['background']).toBe(
      'linear-gradient(150deg, var(--t2-fill-a) 0%, var(--t2-fill-b) 100%)',
    )
  })

  /** 验证径向渐变输出椭圆双百分比尺寸与圆心。 */
  it('radial 用 ellipse 双百分比：circle 的显式半径只能是长度', () => {
    const style = styleOf({
      fills: [
        {
          kind: 'radial',
          id: 'g',
          cx: 0.25,
          cy: 0,
          r: 0.54,
          stops: TWO_STOPS,
          opacity: 1,
        },
      ],
    })
    expect(style['background']).toBe(
      'radial-gradient(ellipse 54% 54% at 25% 0%, var(--t2-fill-a) 0%, var(--t2-fill-b) 100%)',
    )
  })

  /** 验证不足两个色标的渐变层被丢弃。 */
  it('色标少于两个的渐变整层丢弃：留着它整条 background 连同别的层一起报废', () => {
    const oneStop = [stop('a', '#001', 0)]
    const linear = styleOf({
      fills: [
        solidFill('s', '#001'),
        { kind: 'linear', id: 'g', angle: 0, stops: oneStop, opacity: 1 },
      ],
    })
    expect(linear['background']).toBe('linear-gradient(#001, #001)')
    const radial = styleOf({
      fills: [
        {
          kind: 'radial',
          id: 'g',
          cx: 0.5,
          cy: 0.5,
          r: 0.5,
          stops: [],
          opacity: 1,
        },
      ],
    })
    expect('background' in radial).toBe(false)
  })

  /** 验证重复条纹填充的间隙与线宽计算。 */
  it('repeat 的线宽是 gap 之后再加 width，管接头那一条逐值对得上', () => {
    const style = styleOf({
      fills: [
        {
          kind: 'repeat',
          id: 'r',
          angle: 90,
          color: 'var(--t2-accent)',
          width: 2,
          gap: 18,
          opacity: 1,
        },
      ],
    })
    expect(style['background']).toBe(
      'repeating-linear-gradient(90deg, transparent 0 18px, var(--t2-accent) 18px 20px)',
    )
  })

  /** 验证图片填充四种铺放模式映射。 */
  it('image 四档铺法各出一套位置/尺寸/平铺', () => {
    const expected: Record<Twin2dBackgroundFit, string> = {
      cover: 'center center / cover no-repeat',
      contain: 'center center / contain no-repeat',
      stretch: 'center center / 100% 100% no-repeat',
      tile: 'left top / auto repeat',
    }
    for (const [fit, css] of Object.entries(expected)) {
      const style = styleOf({
        fills: [
          {
            kind: 'image',
            id: 'i',
            ref: 'https://cdn/a.png',
            fit: fit as Twin2dBackgroundFit,
            opacity: 1,
          },
        ],
      })
      expect(style['background']).toBe(`url("https://cdn/a.png") ${css}`)
    }
  })

  /** 验证未解析素材或非法地址的图片填充层被丢弃。 */
  it('素材解析没装配时 asset: 与带引号括号的地址都整层丢弃，不发必 404 的请求', () => {
    const unresolved = styleOf({
      fills: [
        { kind: 'image', id: 'i', ref: 'asset:abc', fit: 'cover', opacity: 1 },
      ],
    })
    expect('background' in unresolved).toBe(false)
    const injected = styleOf({
      fills: [
        {
          kind: 'image',
          id: 'i',
          ref: 'https://cdn/a.png")　;x(',
          fit: 'cover',
          opacity: 1,
        },
      ],
    })
    expect('background' in injected).toBe(false)
  })
})

/** 验证素材底图解析与地址安全过滤。 */
describe('paintBox 的素材底图', () => {
  afterEach(() => {
    __resetTwin2dAssets()
  })

  /** 验证素材引用通过注入解析器转换为底图地址。 */
  it('asset: 经素材解析槽换成地址再铺', () => {
    configureTwin2dAssets({
      resolveIcon: () => '',
      resolveImage: (ref) => `/oss/images/${ref.slice('asset:'.length)}`,
    })

    const style = styleOf({
      fills: [
        { kind: 'image', id: 'i', ref: 'asset:abc', fit: 'cover', opacity: 1 },
      ],
    })

    expect(style['background']).toBe(
      'url("/oss/images/abc") center center / cover no-repeat',
    )
  })

  /** 验证解析结果包含非法字符时丢弃底图层。 */
  it('解析出来的地址带引号括号时同样整层丢弃', () => {
    configureTwin2dAssets({
      resolveIcon: () => '',
      resolveImage: () => '/oss/a").png',
    })

    const style = styleOf({
      fills: [
        { kind: 'image', id: 'i', ref: 'asset:abc', fit: 'cover', opacity: 1 },
      ],
    })

    expect('background' in style).toBe(false)
  })
})

/** 验证盒图元边框样式输出。 */
describe('paintBox 的边框', () => {
  /** 验证四边均启用时输出边框简写。 */
  it('四边全开走一条简写', () => {
    expect(styleOf({})['border']).toBe('1.5px solid var(--t2-accent)')
  })

  /** 验证关闭的单边不输出对应边框声明。 */
  it('关掉的边不产声明：产 none 会把外层给的边框一起压掉', () => {
    const style = styleOf({
      border: {
        ...BASE_PRIM.border,
        sides: { top: true, right: false, bottom: true, left: false },
      },
    })
    expect(style['border']).toBeUndefined()
    expect(style['border-top']).toBe('1.5px solid var(--t2-accent)')
    expect(style['border-bottom']).toBe('1.5px solid var(--t2-accent)')
    expect('border-right' in style).toBe(false)
    expect('border-left' in style).toBe(false)
  })

  /** 验证边框样式为 none 时不输出边框声明。 */
  it('style: none 一条边框声明都不产', () => {
    const style = styleOf({ border: { ...BASE_PRIM.border, style: 'none' } })
    expect('border' in style).toBe(false)
    expect('border-top' in style).toBe(false)
  })

  /** 验证非法边框颜色回退为 currentColor。 */
  it('边框色里的脏值被消毒回 currentColor 而不是原样注入', () => {
    const style = styleOf({
      border: { ...BASE_PRIM.border, color: 'url(http://x/a.png)' },
    })
    expect(style['border']).toBe('1.5px solid currentColor')
  })
})

/** 验证三种圆角形式的样式输出。 */
describe('paintBox 的圆角三形', () => {
  /** 验证数值圆角输出像素单位。 */
  it('一个数按设计像素', () => {
    expect(styleOf({})['border-radius']).toBe('8px')
  })

  /** 验证胶囊圆角输出语义变量。 */
  it('pill 走语义 token 而不是一个魔数', () => {
    expect(styleOf({ radius: 'pill' })['border-radius']).toBe(
      'var(--radius-pill)',
    )
  })

  /** 验证四元圆角数组按四角顺序输出。 */
  it('四元组按 CSS 的角序 tl/tr/br/bl', () => {
    expect(styleOf({ radius: [1, 2, 3, 4] })['border-radius']).toBe(
      '1px 2px 3px 4px',
    )
  })
})

/** 验证盒图元阴影样式输出。 */
describe('paintBox 的阴影', () => {
  /** 验证空阴影列表不输出 box-shadow。 */
  it('空数组一条 box-shadow 都不产', () => {
    expect('box-shadow' in styleOf({})).toBe(false)
  })

  /** 验证内外阴影按原顺序合并输出。 */
  it('inset 与外阴影混排按文档序合成一条', () => {
    const style = styleOf({
      shadows: [
        {
          id: 'in',
          inset: true,
          x: 0,
          y: 0,
          blur: 14,
          spread: 0,
          color: 'rgba(0,0,0,.24)',
        },
        {
          id: 'out',
          inset: false,
          x: 0,
          y: 8,
          blur: 18,
          spread: 2,
          color: 'var(--t2-accent)',
        },
      ],
    })
    expect(style['box-shadow']).toBe(
      'inset 0px 0px 14px 0px rgba(0,0,0,.24), 0px 8px 18px 2px var(--t2-accent)',
    )
  })

  /** 验证非法阴影颜色回退为 currentColor。 */
  it('阴影色里的脏值被消毒回 currentColor', () => {
    const style = styleOf({
      shadows: [
        {
          id: 's',
          inset: false,
          x: 0,
          y: 0,
          blur: 8,
          spread: 0,
          color: '@import x',
        },
      ],
    })
    expect(style['box-shadow']).toBe('0px 0px 8px 0px currentColor')
  })
})

/** 验证背景模糊、裁剪与光标样式输出。 */
describe('paintBox 的模糊、裁剪与光标', () => {
  /** 验证仅正数模糊半径输出 backdrop-filter。 */
  it('backdropBlur 只在正数时产声明', () => {
    expect(styleOf({ backdropBlur: 8 })['backdrop-filter']).toBe('blur(8px)')
    expect('backdrop-filter' in styleOf({})).toBe(false)
  })

  /** 验证仅开启裁剪时输出 overflow:hidden。 */
  it('clip 为真才 overflow:hidden', () => {
    expect(styleOf({ clip: true })['overflow']).toBe('hidden')
    expect('overflow' in styleOf({})).toBe(false)
  })

  /** 验证默认光标不输出声明而显式光标正常输出。 */
  it('cursor 的 default 一档不产声明：产了会把可点节点的 pointer 压回箭头', () => {
    expect(styleOf({ cursor: 'help' })['cursor']).toBe('help')
    expect(styleOf({ cursor: 'pointer' })['cursor']).toBe('pointer')
    expect('cursor' in styleOf({})).toBe(false)
  })
})

/** 验证盒图元输出与公共基类的组合关系。 */
describe('paintBox 与基类的关系', () => {
  /** 验证输出包含恒定盒模型常量声明。 */
  it('§9.4 的三样恒定输出照搬 paintCommon，不在这里再写一遍', () => {
    const style = styleOf({})
    for (const [key, value] of Object.entries(TWIN_2D_BOX_CONSTANTS)) {
      expect(style[key]).toBe(value)
    }
  })

  /** 验证显式最小宽度覆盖默认最小宽度零。 */
  it('显式给的 minWidth 盖得住恒定的 min-width:0，反过来写就是 188px 静默失效', () => {
    const style = styleOf({ minWidth: 188 })
    expect(style['min-width']).toBe('188px')
    expect(style['min-height']).toBe('0')
  })

  /** 验证基类属性与动画类名被保留。 */
  it('基类那几项原样带出来，不被 box 自己的声明顶掉', () => {
    const out = paintBox(
      prim({
        z: 10,
        opacity: 0.5,
        pointerEvents: 'none',
        anim: { kind: 'pulse', durationMs: 1200 },
      }),
      CTX,
    )
    expect(out.style['z-index']).toBe('10')
    expect(out.style['opacity']).toBe('0.5')
    expect(out.style['pointer-events']).toBe('none')
    expect(out.style['width']).toBe('34px')
    expect(out.classes).toEqual(['t2-anim-pulse'])
    expect(out.attrs).toEqual({})
  })

  /** 验证隐藏盒图元返回空样式结果。 */
  it('hidden 的 box 一条样式都不产，连恒定三样也不产', () => {
    expect(paintBox(prim({ hidden: true, clip: true }), CTX)).toEqual({
      style: {},
      classes: [],
      attrs: {},
    })
  })
})
