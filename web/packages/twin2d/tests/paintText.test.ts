/**
 * @fileoverview 文本与图标图元绘制测试，验证字体回退、排版、阴影、描边、槽位状态、内容解析与图标颜色策略。
 */
import { describe, expect, it } from 'vitest'

import {
  isFixedColorSprite,
  paintIco,
  paintSlotState,
  paintText,
  resolveIcoSrc,
  resolveTxtContent,
  txtTitleAttrs,
} from '../src/paintText'
import type { Twin2dPaintCtx } from '../src/paintCommon'
import type {
  Twin2dSlotRead,
  Twin2dSlotState,
  Twin2dTextCtx,
} from '../src/paintText'
import type { Twin2dNode } from '../src/types'
import type {
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dShadow,
  Twin2dTxtPrim,
} from '../src/typesPrim'
import type { FontValue } from '@dt/contracts'

// 基础节点夹具
const NODE: Twin2dNode = {
  id: 'n-7f3a',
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

// 默认绘制上下文夹具
const CTX: Twin2dPaintCtx = {
  node: NODE,
  boxW: 200,
  boxH: 120,
  idPrefix: 't2-1',
}

// 基础文本图元夹具
const TXT: Twin2dTxtPrim = {
  id: 'title',
  kind: 'txt',
  at: { kind: 'flow' },
  size: { w: 'auto', h: 'auto' },
  minWidth: null,
  maxWidth: null,
  z: 1,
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
  src: { kind: 'label' },
  font: {},
  lineHeight: null,
  align: 'start',
  baseline: 'auto',
  nowrap: false,
  ellipsis: false,
  titleAttr: false,
  shadows: [],
  outline: null,
}

// 基础图标图元夹具
const ICO: Twin2dIcoPrim = {
  id: 'glyph',
  kind: 'ico',
  at: { kind: 'flow' },
  size: { w: 30, h: 30 },
  minWidth: null,
  maxWidth: null,
  z: 1,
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
  src: { kind: 'none' },
  color: 'currentColor',
}

// 基础阴影夹具
const SHADOW: Twin2dShadow = {
  id: 'glow',
  inset: false,
  x: 0,
  y: 0,
  blur: 3,
  spread: 4,
  color: 'var(--t2-accent)',
}

/**
 * 基于基础夹具构造文本图元。
 * @param patch 需要覆盖的图元字段
 */
function txt(patch: Partial<Twin2dTxtPrim>): Twin2dTxtPrim {
  return { ...TXT, ...patch }
}

/**
 * 基于基础夹具构造图标图元。
 * @param src 图标来源配置
 * @param color 图标颜色
 */
function ico(src: Twin2dIcoSrc, color = 'var(--t2-accent)'): Twin2dIcoPrim {
  return { ...ICO, src, color }
}

/**
 * 计算指定文本图元覆盖配置生成的样式对象。
 * @param patch 需要覆盖的图元字段
 */
function styleOf(patch: Partial<Twin2dTxtPrim>): Record<string, string> {
  return paintText(txt(patch), CTX).style
}

/**
 * 计算指定字体配置生成的样式对象。
 * @param font 字体配置对象
 */
function fontStyle(font: FontValue): Record<string, string> {
  return styleOf({ font })
}

/**
 * 构造返回固定槽位读取结果的文本上下文。
 * @param read 槽位读取结果
 */
function textCtx(read: Twin2dSlotRead | null): Twin2dTextCtx {
  return { node: NODE, readSlot: () => read }
}

// 槽位格式化测试夹具
const SLOT_FORMAT = {
  precision: 1,
  format: 'auto' as const,
  unit: 'kW',
  enumMap: {},
  placeholder: '--',
}

/**
 * 构造指定状态的槽位读取结果夹具。
 * @param state 槽位状态
 * @param patch 需要覆盖的读取结果字段
 */
function readOf(
  state: Twin2dSlotState,
  patch: Partial<Twin2dSlotRead> = {},
): Twin2dSlotRead {
  return { slot: SLOT_FORMAT, value: null, state, reason: '', ...patch }
}

/** 验证字体缺失键不输出声明并跟随主题。 */
describe('paintText 的字体：缺席键跟随主题', () => {
  /** 验证仅提供字号时省略其余字体属性声明。 */
  it('给了 size 没给 color 时只输出 font-size，其余四键一个声明都不产', () => {
    const style = fontStyle({ size: 18 })
    expect(style['font-size']).toBe('18px')
    expect(style['color']).toBeUndefined()
    expect(style['font-family']).toBeUndefined()
    expect(style['font-weight']).toBeUndefined()
    expect(style['letter-spacing']).toBeUndefined()
  })

  /** 验证提供全部字体属性时输出完整字体声明。 */
  it('五键全给时逐项落成声明，字重的关键字形也照写', () => {
    const style = fontStyle({
      family: 'var(--font-display)',
      size: 32,
      weight: 600,
      letterSpacing: 0.5,
      color: 'var(--text-primary)',
    })
    expect(style).toMatchObject({
      'font-family': 'var(--font-display)',
      'font-size': '32px',
      'font-weight': '600',
      'letter-spacing': '0.5px',
      color: 'var(--text-primary)',
    })
    expect(fontStyle({ weight: 'bold' })['font-weight']).toBe('bold')
  })

  /** 验证空字体对象不输出字体相关声明。 */
  it('font 整个空对象时一条字体声明都不产', () => {
    const style = fontStyle({})
    expect(style['font-family']).toBeUndefined()
    expect(style['font-size']).toBeUndefined()
    expect(style['font-weight']).toBeUndefined()
    expect(style['letter-spacing']).toBeUndefined()
    expect(style['color']).toBeUndefined()
  })

  /** 验证非法字体族与颜色被过滤而不输出。 */
  it('字体族与字色被消毒拒掉时回落成跟随主题，而不是原样注入', () => {
    const style = fontStyle({
      family: 'url(https://x.example/f.woff)',
      color: 'url(https://x.example/c)',
    })
    expect(style['font-family']).toBeUndefined()
    expect(style['color']).toBeUndefined()
  })
})

/** 验证等宽数字字体对应的类名挂载规则。 */
describe('paintText 的 .t2-digit：tabular-nums 由样式表配', () => {
  /** 验证使用数字字体变量时挂载等宽数字类。 */
  it('family 含 --font-digit 时挂 .t2-digit', () => {
    const out = paintText(txt({ font: { family: 'var(--font-digit)' } }), CTX)
    expect(out.classes).toContain('t2-digit')
  })

  /** 验证非数字字体不挂载等宽数字类。 */
  it('family 不含 --font-digit 时不挂 .t2-digit', () => {
    const out = paintText(txt({ font: { family: 'var(--font-sans)' } }), CTX)
    expect(out.classes).not.toContain('t2-digit')
  })

  /** 验证非法字体族被过滤时不挂载等宽数字类。 */
  it('family 被消毒拒掉时连 .t2-digit 也不挂', () => {
    const out = paintText(
      txt({ font: { family: 'url(x) var(--font-digit)' } }),
      CTX,
    )
    expect(out.classes).not.toContain('t2-digit')
  })
})

/** 验证文本对齐、基线、换行与省略样式。 */
describe('paintText 的排版四项', () => {
  /** 验证三档水平对齐映射。 */
  it('align 三档逐档落到 text-align', () => {
    expect(styleOf({ align: 'start' })['text-align']).toBe('start')
    expect(styleOf({ align: 'center' })['text-align']).toBe('center')
    expect(styleOf({ align: 'end' })['text-align']).toBe('end')
  })

  /** 验证纵向基线对齐及 auto 省略策略。 */
  it('baseline 落到 align-self；auto 一档不产声明，交给父级的 align', () => {
    expect(styleOf({ baseline: 'auto' })['align-self']).toBeUndefined()
    expect(styleOf({ baseline: 'baseline' })['align-self']).toBe('baseline')
    expect(styleOf({ baseline: 'center' })['align-self']).toBe('center')
  })

  /** 验证不换行开关样式输出。 */
  it('nowrap 开才产 white-space，关时不产（免得压掉继承来的折行）', () => {
    expect(styleOf({ nowrap: true })['white-space']).toBe('nowrap')
    expect(styleOf({ nowrap: false })['white-space']).toBeUndefined()
  })

  /** 验证省略号开关同时控制溢出隐藏与省略样式。 */
  it('ellipsis 开时 overflow 与 text-overflow 一起产，缺一个就不打点', () => {
    const on = styleOf({ ellipsis: true })
    expect(on['overflow']).toBe('hidden')
    expect(on['text-overflow']).toBe('ellipsis')
    const off = styleOf({ ellipsis: false })
    expect(off['overflow']).toBeUndefined()
    expect(off['text-overflow']).toBeUndefined()
  })
})

/** 验证文本阴影输出为 text-shadow。 */
describe('paintText 的阴影：落 text-shadow 而不是 box-shadow', () => {
  /** 验证阴影仅输出 text-shadow 而不输出 box-shadow。 */
  it('阴影写进 text-shadow，box-shadow 一条都不产', () => {
    const style = styleOf({ shadows: [SHADOW] })
    expect(style['text-shadow']).toBe('0px 0px 3px var(--t2-accent)')
    expect(style['box-shadow']).toBeUndefined()
  })

  /** 验证多条文本阴影合并且不包含内阴影关键字。 */
  it('多条阴影逗号拼接，且逐条只取 x/y/blur/color', () => {
    const second: Twin2dShadow = { ...SHADOW, id: 'lift', x: 1, y: 2, blur: 6 }
    const style = styleOf({ shadows: [SHADOW, second] })
    expect(style['text-shadow']).toBe(
      '0px 0px 3px var(--t2-accent), 1px 2px 6px var(--t2-accent)',
    )
    expect(style['text-shadow']).not.toContain('inset')
  })

  /** 验证非法阴影颜色回退为 currentColor。 */
  it('阴影色被消毒拒掉时回落 currentColor，而不是让整条声明报废', () => {
    const dirty: Twin2dShadow = { ...SHADOW, color: 'url(https://x.example)' }
    expect(styleOf({ shadows: [dirty] })['text-shadow']).toBe(
      '0px 0px 3px currentColor',
    )
  })

  /** 验证空阴影列表不输出 text-shadow。 */
  it('没有阴影时不产 text-shadow 声明', () => {
    expect(styleOf({ shadows: [] })['text-shadow']).toBeUndefined()
  })
})

/** 验证文本描边样式输出。 */
describe('paintText 的描边字', () => {
  /** 验证启用描边时输出描边宽度、颜色与绘制顺序。 */
  it('outline 产 paint-order 与 -webkit-text-stroke-*，少了 paint-order 字会变虚', () => {
    const style = styleOf({
      outline: { width: 3, color: 'var(--surface-base)' },
    })
    expect(style).toMatchObject({
      '-webkit-text-stroke-width': '3px',
      '-webkit-text-stroke-color': 'var(--surface-base)',
      'paint-order': 'stroke',
    })
  })

  /** 验证非法描边颜色回退为 currentColor。 */
  it('outline 的颜色被消毒拒掉时回落 currentColor', () => {
    const style = styleOf({ outline: { width: 2, color: 'url(x)' } })
    expect(style['-webkit-text-stroke-color']).toBe('currentColor')
  })

  /** 验证无描边时不输出描边相关声明。 */
  it('outline 为 null 时三条声明一条都不产', () => {
    const style = styleOf({ outline: null })
    expect(style['paint-order']).toBeUndefined()
    expect(style['-webkit-text-stroke-width']).toBeUndefined()
    expect(style['-webkit-text-stroke-color']).toBeUndefined()
  })
})

/** 验证槽位读取四档状态对应的样式、类名与属性。 */
describe('paintSlotState 的取数四档', () => {
  /** 验证正常状态不产生附加样式与属性。 */
  it('有值那一档一条样式都不产，档位不碰样式数据', () => {
    const out = paintSlotState(readOf('ok', { value: 63.4 }))

    expect(out).toEqual({ style: {}, classes: [], attrs: {} })
  })

  /** 验证空读取结果不产生附加样式与属性。 */
  it('没有档位可言时也一条都不产', () => {
    expect(paintSlotState(null)).toEqual({ style: {}, classes: [], attrs: {} })
  })

  /** 验证未绑定状态仅覆盖文字颜色。 */
  it('未配来源那一档只压字色', () => {
    const out = paintSlotState(readOf('unbound'))

    expect(out.style).toEqual({ color: 'var(--text-disabled)' })
    expect(out.classes).toEqual([])
  })

  /** 验证待首帧状态叠加文字颜色、透明度与呼吸动画类。 */
  it('等首帧那一档在同一个字色上再加透明度与呼吸', () => {
    const out = paintSlotState(readOf('pending'))

    expect(out.style['color']).toBe('var(--text-disabled)')
    expect(out.style['opacity']).toBe('0.45')
    expect(out.classes).toEqual(['t2-anim-breathe'])
  })

  /** 验证待首帧状态同时输出动画时长变量。 */
  it('呼吸那一档连时长一起给', () => {
    expect(paintSlotState(readOf('pending')).style['--t2-anim-dur']).toBe(
      '1600ms',
    )
  })

  /** 验证错误状态输出危险色并挂载错误原因提示。 */
  it('取不到那一档变色并把原因挂到 title 上', () => {
    const out = paintSlotState(readOf('error', { reason: '通道断了' }))

    expect(out.style).toEqual({ color: 'var(--state-danger)' })
    expect(out.attrs).toEqual({ title: '通道断了' })
  })

  /** 验证缺少错误原因时不挂载空提示属性。 */
  it('说不出原因时不挂 title', () => {
    expect(paintSlotState(readOf('error')).attrs).toEqual({})
  })
})

/** 验证文本图元与槽位状态样式的叠加优先级。 */
describe('paintText 叠取数档位', () => {
  /** 验证状态文字颜色覆盖字体配置颜色。 */
  it('档位色压过样式数据里配的字色', () => {
    const prim = txt({ font: { color: 'var(--t2-accent)' } })

    expect(paintText(prim, CTX, readOf('error')).style['color']).toBe(
      'var(--state-danger)',
    )
  })

  /** 验证正常状态保留字体配置颜色。 */
  it('有值那一档照旧用样式数据里配的字色', () => {
    const prim = txt({ font: { color: 'var(--t2-accent)' } })

    expect(
      paintText(prim, CTX, readOf('ok', { value: 1 })).style['color'],
    ).toBe('var(--t2-accent)')
  })

  /** 验证待首帧透明度覆盖基础透明度。 */
  it('等首帧那一档的透明度压过基类给的那一份', () => {
    const out = paintText(txt({ opacity: 1 }), CTX, readOf('pending'))

    expect(out.style['opacity']).toBe('0.45')
    expect(out.classes).toContain('t2-anim-breathe')
  })

  /** 验证数字字体类与状态动画类共存。 */
  it('等宽数字类与档位类叠得起来，不互相顶掉', () => {
    const prim = txt({ font: { family: 'var(--font-digit)' } })

    expect(paintText(prim, CTX, readOf('pending')).classes).toEqual([
      't2-digit',
      't2-anim-breathe',
    ])
  })

  /** 验证隐藏文本图元不输出状态样式与属性。 */
  it('hidden 的一枝连档位色都不产', () => {
    const out = paintText(txt({ hidden: true }), CTX, readOf('error'))

    expect(out.style).toEqual({})
    expect(out.attrs).toEqual({})
  })
})

/** 验证文本图元与公共基类输出的组合关系。 */
describe('paintText 与基类', () => {
  /** 验证文本图元透传基类样式且默认属性为空。 */
  it('基类那几项照出，没喂档位时 attrs 空（title 不走 attrs）', () => {
    const out = paintText(txt({ z: 4, opacity: 0.5 }), CTX)
    expect(out.style['z-index']).toBe('4')
    expect(out.style['opacity']).toBe('0.5')
    expect(out.style['pointer-events']).toBe('inherit')
    expect(out.attrs).toEqual({})
  })

  /** 验证隐藏文本图元返回空样式与空类名。 */
  it('hidden 的文本图元连字体与排版声明都不产', () => {
    const out = paintText(
      txt({ hidden: true, font: { size: 18 }, nowrap: true }),
      CTX,
    )
    expect(out.style).toEqual({})
    expect(out.classes).toEqual([])
  })
})

/** 验证文本提示属性生成规则。 */
describe('txtTitleAttrs', () => {
  /** 验证开启提示且文本非空时输出 title 属性。 */
  it('titleAttr 开且有文本时挂完整文本', () => {
    expect(txtTitleAttrs(txt({ titleAttr: true }), '一号换热站')).toEqual({
      title: '一号换热站',
    })
  })

  /** 验证文本为空时不输出 title 属性。 */
  it('文本为空时不挂，免得 hover 出一个空气泡', () => {
    expect(txtTitleAttrs(txt({ titleAttr: true }), '')).toEqual({})
  })

  /** 验证关闭提示开关时不输出 title 属性。 */
  it('titleAttr 关时不挂', () => {
    expect(txtTitleAttrs(txt({ titleAttr: false }), '一号换热站')).toEqual({})
  })
})

/** 验证文本图元各来源的内容解析。 */
describe('resolveTxtContent 的四档来源', () => {
  /** 验证字面量来源保留首尾空白。 */
  it('lit 一档原样出，首尾空白是排版的一部分', () => {
    expect(
      resolveTxtContent({ kind: 'lit', text: ' 输出 ' }, textCtx(null)),
    ).toBe(' 输出 ')
  })

  /** 验证槽位来源按精度与单位格式化数值。 */
  it('slot 一档走 formatSlotValue：精度与单位都由槽位口径决定', () => {
    const read: Twin2dSlotRead = {
      value: 63.44,
      slot: {
        precision: 1,
        format: 'auto',
        unit: 'kW',
        enumMap: {},
        placeholder: '',
      },
      state: 'ok',
      reason: '',
    }
    expect(
      resolveTxtContent({ kind: 'slot', slot: 'power' }, textCtx(read)),
    ).toBe('63.4 kW')
  })

  /** 验证槽位来源优先使用枚举映射文本。 */
  it('slot 一档的映射表优先于数值，说明格式化没有第二份实现', () => {
    const read: Twin2dSlotRead = {
      value: 1,
      slot: {
        precision: 0,
        format: 'auto',
        unit: 'kW',
        enumMap: { '1': '运行' },
        placeholder: '',
      },
      state: 'ok',
      reason: '',
    }
    expect(
      resolveTxtContent({ kind: 'slot', slot: 'run' }, textCtx(read)),
    ).toBe('运行')
  })

  /** 验证缺失槽位时返回默认占位符。 */
  it('槽键悬空时回「—」而不是空串', () => {
    expect(
      resolveTxtContent({ kind: 'slot', slot: 'ghost' }, textCtx(null)),
    ).toBe('—')
  })

  /** 验证非正常状态槽位均按占位符输出。 */
  it('非有值三档按无值格式化，显示槽位自己的占位符', () => {
    const stale = { value: 63.44 }
    const texts = (['unbound', 'pending', 'error'] as const).map((state) =>
      resolveTxtContent(
        { kind: 'slot', slot: 'power' },
        textCtx(readOf(state, stale)),
      ),
    )

    expect(texts).toEqual(['--', '--', '--'])
  })

  /** 验证标签来源返回节点名称且为空时不回退。 */
  it('label 一档出节点显示名；显示名为空就是空，不回落成 id', () => {
    expect(resolveTxtContent({ kind: 'label' }, textCtx(null))).toBe(
      '一号换热站',
    )
    const blank: Twin2dTextCtx = {
      node: { ...NODE, label: '' },
      readSlot: () => null,
    }
    expect(resolveTxtContent({ kind: 'label' }, blank)).toBe('')
  })

  /** 验证标识来源返回节点标识。 */
  it('id 一档出节点 id', () => {
    expect(resolveTxtContent({ kind: 'id' }, textCtx(null))).toBe('n-7f3a')
  })
})

/** 验证图标图元各来源解析与地址校验。 */
describe('resolveIcoSrc 的四来源', () => {
  /** 验证空来源返回空档。 */
  it('none 一档回空档', () => {
    expect(resolveIcoSrc({ kind: 'none' })).toEqual({ kind: 'none' })
  })

  /** 验证名称来源保留注册图标名。 */
  it('name 一档带出 DtIcon 的注册名', () => {
    expect(resolveIcoSrc({ kind: 'name', name: 'gauge' })).toEqual({
      kind: 'name',
      name: 'gauge',
    })
  })

  /** 验证内置图标来源正确标注是否固定配色。 */
  it('sprite 一档带出 id 与「颜色写死没写死」的判定', () => {
    expect(resolveIcoSrc({ kind: 'sprite', id: 'ico-src-solar' })).toEqual({
      kind: 'sprite',
      id: 'ico-src-solar',
      fixedColor: true,
    })
    expect(resolveIcoSrc({ kind: 'sprite', id: 'ico-tap' })).toEqual({
      kind: 'sprite',
      id: 'ico-tap',
      fixedColor: false,
    })
  })

  /** 验证素材引用通过注入解析器转换为地址。 */
  it('asset 一档走注入的解析槽拿地址', () => {
    const out = resolveIcoSrc(
      { kind: 'asset', ref: 'asset:9f2' },
      (ref) => `https://oss.example/icons/${ref}`,
    )
    expect(out).toEqual({
      kind: 'asset',
      url: 'https://oss.example/icons/asset:9f2',
    })
  })

  /** 验证未注入素材解析器时返回空档。 */
  it('解析槽未注入时落回空档：图标消失这件事由诊断说，不在这里造地址', () => {
    expect(resolveIcoSrc({ kind: 'asset', ref: 'asset:9f2' })).toEqual({
      kind: 'none',
    })
  })

  /** 验证解析结果为空白串时返回空档。 */
  it('解析槽回空白串时同样落回空档', () => {
    expect(
      resolveIcoSrc({ kind: 'asset', ref: 'asset:9f2' }, () => '  '),
    ).toEqual({ kind: 'none' })
  })

  /** 验证合法 HTTPS 图标地址可直接解析使用。 */
  it.each([
    'https://cdn.example.test/icon.png',
    'HTTPS://cdn.example.test/icon.svg?token=abc%2B123#glyph',
  ])('HTTPS 图标无需素材库解析即可使用原地址 %s', (url) => {
    expect(resolveIcoSrc({ kind: 'asset', ref: url })).toEqual({
      kind: 'asset',
      url,
    })
  })

  /** 验证非法或不受支持的图标地址回退为空档。 */
  it.each([
    '//cdn.example.test/icon.png',
    'http://cdn.example.test/icon.png',
    'https:///cdn.example.test/icon.png',
    'https://[invalid',
    'https://user:pass@cdn.example.test/icon.png',
    'javascript:noop()',
    'data:text/html,example',
  ])('不把无效或不受支持的输入用作图标地址 %s', (ref) => {
    expect(resolveIcoSrc({ kind: 'asset', ref })).toEqual({ kind: 'none' })
  })

  /** 验证手绘图标来源保留画框与路径列表。 */
  it('draw 一档带出 viewBox 与逐笔几何', () => {
    const src: Twin2dIcoSrc = {
      kind: 'draw',
      viewBox: [48, 48],
      parts: [
        {
          shape: { kind: 'line', x1: 0, y1: 0, x2: 48, y2: 48 },
          fill: { kind: 'none' },
          strokes: [],
        },
      ],
    }
    const out = resolveIcoSrc(src)
    expect(out).toEqual({ kind: 'draw', viewBox: [48, 48], parts: src.parts })
  })
})

/** 验证固定配色内置图标名单判定。 */
describe('isFixedColorSprite：4 枚插画式图标', () => {
  /** 验证四枚插画式图标返回真而其余图标返回假。 */
  it('4 枚能源源图标在名单里，另 7 枚不在', () => {
    expect(isFixedColorSprite('ico-src-waste-heat')).toBe(true)
    expect(isFixedColorSprite('ico-src-steam')).toBe(true)
    expect(isFixedColorSprite('ico-src-air-source')).toBe(true)
    expect(isFixedColorSprite('ico-src-solar')).toBe(true)
    expect(isFixedColorSprite('ico-vsl-tank')).toBe(false)
    expect(isFixedColorSprite('ico-hx')).toBe(false)
  })
})

/** 验证不同图标来源下的颜色输出规则。 */
describe('paintIco 的 color 分档', () => {
  /** 验证名称与手绘图标输出颜色声明。 */
  it('name 与 draw 两档吃 currentColor，color 生效', () => {
    expect(
      paintIco(ico({ kind: 'name', name: 'gauge' }), CTX).style['color'],
    ).toBe('var(--t2-accent)')
    const draw = ico({ kind: 'draw', viewBox: [48, 48], parts: [] })
    expect(paintIco(draw, CTX).style['color']).toBe('var(--t2-accent)')
  })

  /** 验证单色内置图标输出颜色声明。 */
  it('7 枚单色 sprite 上 color 生效', () => {
    const out = paintIco(ico({ kind: 'sprite', id: 'ico-term-ac' }), CTX)
    expect(out.style['color']).toBe('var(--t2-accent)')
  })

  /** 验证固定配色内置图标不输出颜色声明。 */
  it('4 枚插画式 sprite 上不产 color 声明：颜色是插画的一部分', () => {
    const out = paintIco(ico({ kind: 'sprite', id: 'ico-src-steam' }), CTX)
    expect(out.style['color']).toBeUndefined()
  })

  /** 验证素材图标不输出颜色声明。 */
  it('asset 一档不产 color：图片里的颜色拿不到 currentColor', () => {
    const out = paintIco(ico({ kind: 'asset', ref: 'asset:9f2' }), CTX)
    expect(out.style['color']).toBeUndefined()
  })

  /** 验证空来源图标不输出颜色声明。 */
  it('none 一档不产 color', () => {
    expect(paintIco(ico({ kind: 'none' }), CTX).style['color']).toBeUndefined()
  })

  /** 验证非法图标颜色回退为 currentColor。 */
  it('color 被消毒拒掉时回落 currentColor', () => {
    const dirty = ico({ kind: 'name', name: 'gauge' }, 'url(https://x.example)')
    expect(paintIco(dirty, CTX).style['color']).toBe('currentColor')
  })

  /** 验证隐藏图标不输出样式与属性。 */
  it('hidden 的图标图元不产任何样式', () => {
    const out = paintIco(
      { ...ico({ kind: 'name', name: 'gauge' }), hidden: true },
      CTX,
    )
    expect(out.style).toEqual({})
    expect(out.attrs).toEqual({})
  })

  /** 验证图标图元透传基类样式且属性为空。 */
  it('基类那几项照出，attrs 恒空', () => {
    const out = paintIco({ ...ico({ kind: 'name', name: 'gauge' }), z: 2 }, CTX)
    expect(out.style['z-index']).toBe('2')
    expect(out.attrs).toEqual({})
  })
})

/** 验证文本图元行高样式输出。 */
describe('paintText 的行高', () => {
  /** 验证未配置行高时不输出 line-height。 */
  it('不给行高时一个声明都不产——写 normal 会把外层继承来的行高一起顶掉', () => {
    expect(paintText(TXT, CTX).style['line-height']).toBeUndefined()
  })

  /** 验证显式行高以无单位倍数输出。 */
  it('给了行高就出无单位倍数，小数原样', () => {
    expect(paintText({ ...TXT, lineHeight: 1 }, CTX).style['line-height']).toBe(
      '1',
    )
    expect(
      paintText({ ...TXT, lineHeight: 1.55 }, CTX).style['line-height'],
    ).toBe('1.55')
  })

  /** 验证隐藏文本图元不输出行高声明。 */
  it('hidden 的一枝连行高都不产', () => {
    expect(
      paintText({ ...TXT, hidden: true, lineHeight: 1 }, CTX).style[
        'line-height'
      ],
    ).toBeUndefined()
  })
})

/** 验证角标文本来源解析规则。 */
describe('resolveTxtContent 的 badge 一档', () => {
  /** 验证有角标时返回节点角标文本。 */
  it('读节点上的角标文本', () => {
    const ctx = { node: { ...NODE, badge: 'A1' }, readSlot: () => null }

    expect(resolveTxtContent({ kind: 'badge' }, ctx)).toBe('A1')
  })

  /** 验证未配置角标时返回空串而不回退名称。 */
  it('没配角标时给空串，不回落到显示名', () => {
    expect(resolveTxtContent({ kind: 'badge' }, textCtx(null))).toBe('')
  })
})
