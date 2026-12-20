/**
 * @fileoverview 换热器与文字标注预置样式测试，验证结构、外观、交互变体、槽位定义与归一化恒等。
 */
import { describe, expect, it } from 'vitest'

import { statusColor } from '../../src/paintCommon'
import { normalizeNodeStyle } from '../../src/normalizeStyles'
import { TWIN_2D_MISC_STYLES } from '../../src/presets/nodesMisc'
import { TWIN_2D_TERMINAL_STYLES } from '../../src/presets/nodesTerminal'
import { TWIN_2D_PALETTE, mixTransparent } from '../../src/presets/palette'
import { evalCondition } from '../../src/variants'
import type { Twin2dNodeStyle, Twin2dVariant } from '../../src/types'
import type {
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dShadow,
  Twin2dTxtPrim,
} from '../../src/typesPrim'
import type { Twin2dVariantCtx } from '../../src/variants'

const ACCENT = 'var(--t2-accent)' // 节点强调色 CSS 变量引用

/**
 * 递归查找图元树中指定标识的图元。
 * @param prims 待搜索的图元列表
 * @param id 目标图元标识
 */
function walk(prims: readonly Twin2dPrim[], id: string): Twin2dPrim | null {
  for (const prim of prims) {
    if (prim.id === id) return prim
    if (prim.kind === 'box') {
      const hit = walk(prim.children, id)
      if (hit !== null) return hit
    }
  }
  return null
}

/**
 * 按标识查找样式中的图元，缺失时抛出错误。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function primOf(style: Twin2dNodeStyle, id: string): Twin2dPrim {
  const hit = walk(style.prims, id)
  if (hit === null) throw new Error(`预置样式 ${style.id} 里没有图元 ${id}`)
  return hit
}

/**
 * 按标识获取样式中的盒图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function boxOf(style: Twin2dNodeStyle, id: string): Twin2dBoxPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'box') throw new Error(`${id} 不是 box`)
  return prim
}

/**
 * 按标识获取样式中的文本图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function txtOf(style: Twin2dNodeStyle, id: string): Twin2dTxtPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'txt') throw new Error(`${id} 不是 txt`)
  return prim
}

/**
 * 按标识获取样式中的图标图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function icoOf(style: Twin2dNodeStyle, id: string): Twin2dIcoPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'ico') throw new Error(`${id} 不是 ico`)
  return prim
}

/**
 * 按标识查找杂项族预置样式，缺失时抛出错误。
 * @param id 节点样式标识
 */
function styleOf(id: string): Twin2dNodeStyle {
  const hit = TWIN_2D_MISC_STYLES.find((style) => style.id === id)
  if (hit === undefined) throw new Error(`没有预置样式 ${id}`)
  return hit
}

/**
 * 按标识查找样式中的变体，缺失时抛出错误。
 * @param style 目标节点样式
 * @param id 变体标识
 */
function variantOf(style: Twin2dNodeStyle, id: string): Twin2dVariant {
  const hit = style.variants.find((variant) => variant.id === id)
  if (hit === undefined) throw new Error(`${style.id} 没有变体 ${id}`)
  return hit
}

/**
 * 读取变体针对指定图元的补丁，缺失时抛出错误。
 * @param variant 目标变体
 * @param primId 图元标识
 */
function patchOf(variant: Twin2dVariant, primId: string): Twin2dPrimPatch {
  const patch = variant.patch[primId]
  if (patch === undefined) {
    throw new Error(`变体 ${variant.id} 没有补丁 ${primId}`)
  }
  return patch
}

/**
 * 读取图元补丁中的阴影列表，缺失时抛出错误。
 * @param patch 目标图元补丁
 */
function shadowsOf(patch: Twin2dPrimPatch): readonly Twin2dShadow[] {
  const shadows = patch.shadows
  if (shadows === undefined) throw new Error('这条补丁没有换阴影')
  return shadows
}

/**
 * 构造仅设置节点状态的变体求值上下文。
 * @param status 节点状态值
 */
function ctxWith(status: Twin2dVariantCtx['status']): Twin2dVariantCtx {
  return {
    states: new Set(),
    status,
    tags: new Map<string, string>(),
    slots: new Map<string, unknown>(),
    fields: new Map(),
  }
}

/** 验证板式换热器预置样式结构与变体。 */
describe('板式换热器（square）', () => {
  /** 验证换热器身份元数据、默认尺寸与强调色。 */
  it('id / 名字 / 分类 / 尺寸 / 强调色逐值', () => {
    const style = styleOf('heat-exchanger')
    expect(style.name).toBe('板式换热器')
    expect(style.category).toBe('exchanger')
    expect(style.defaultStatus).toBe('online')
    expect(style.size).toEqual({ w: 154, h: 154 })
    expect(style.accent).toBe(TWIN_2D_PALETTE.water)
    expect(style.ports).toEqual([])
  })

  /** 验证换热器居中外壳、内框与图标层级结构。 */
  it('结构：shell 只做居中，里面那枚 frame 铺满并套一枚半宽半高的图标', () => {
    const style = styleOf('heat-exchanger')
    expect(style.prims.map((prim) => prim.id)).toEqual([
      'shell',
      'label-natural',
      'status-dot',
      'badge',
      'label-outer',
    ])
    const shell = boxOf(style, 'shell')
    expect(shell.layout.flow).toBe('none')
    expect(shell.fills).toEqual([])
    expect(shell.border.width).toBe(0)
    expect(shell.radius).toBe(0)
    expect(shell.children.map((prim) => prim.id)).toEqual(['frame'])
    const tile = boxOf(style, 'frame')
    expect(tile.at).toEqual({ kind: 'fill', inset: [0, 0, 0, 0] })
    expect(tile.layout.flow).toBe('none')
    expect(tile.children.map((prim) => prim.id)).toEqual(['glyph'])
    const glyph = icoOf(style, 'glyph')
    expect(glyph.size).toEqual({ w: '50%', h: '50%' })
    expect(glyph.src).toEqual({ kind: 'sprite', id: 'ico-hx' })
    expect(glyph.color).toBe(ACCENT)
  })

  /** 验证换热器方砖边框、圆角、渐变、阴影与过渡配置。 */
  it('方砖逐值：1.5px 描边、8 圆角、150° 渐变，内发光 14% 与外发光 24%', () => {
    const tile = boxOf(styleOf('heat-exchanger'), 'frame')
    expect(tile.border.width).toBe(1.5)
    expect(tile.border.color).toBe(ACCENT)
    expect(tile.radius).toBe(8)
    expect(tile.fills[0]).toMatchObject({ kind: 'linear', angle: 150 })
    expect(tile.shadows.map((shadow) => shadow.blur)).toEqual([14, 8])
    expect(tile.shadows.map((shadow) => shadow.color)).toEqual([
      mixTransparent(ACCENT, 14),
      mixTransparent(ACCENT, 24),
    ])
    expect(tile.transition).toEqual({
      props: ['border-color', 'box-shadow', 'transform'],
      durationMs: 180,
      easing: 'ease',
    })
  })

  /** 验证换热器自然标签摆位、字体与阴影配置。 */
  it('标签在节点盒下方外侧，字号比显示名小 1px', () => {
    const label = txtOf(styleOf('heat-exchanger'), 'label-natural')
    expect(label.at).toEqual({
      kind: 'abs',
      left: '50%',
      right: null,
      top: null,
      bottom: -2,
      tx: '-50%',
      ty: '100%',
    })
    expect(label.src).toEqual({ kind: 'label' })
    expect(label.font).toEqual({
      size: 17,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect(label.nowrap).toBe(true)
    expect(label.titleAttr).toBe(true)
    expect(label.shadows.map((shadow) => shadow.blur)).toEqual([4])
    expect(label.shadows[0]?.color).toBe(mixTransparent(ACCENT, 50))
  })

  /** 验证换热器悬停放大比例与末端样式区分。 */
  it('hover 放大到 1.04，与末端那一档 1.025 逐值不同', () => {
    const hover = variantOf(styleOf('heat-exchanger'), 'hover')
    expect(hover.rootPatch).toEqual({ lift: 3, scale: 1.04, z: 30 })
    const terminalHover = TWIN_2D_TERMINAL_STYLES[0]?.variants.find(
      (variant) => variant.id === 'hover',
    )
    expect(terminalHover?.rootPatch.scale).toBe(1.025)
    expect(hover.rootPatch.scale).not.toBe(terminalHover?.rootPatch.scale)
  })

  /** 验证换热器悬停变体仅更新外框描边与阴影。 */
  it('hover 只换方砖的描边与三重阴影：这一形不追加径向高光，落影是 .22 不是 .24', () => {
    const hover = variantOf(styleOf('heat-exchanger'), 'hover')
    expect(Object.keys(hover.patch)).toEqual(['frame'])
    const tile = hover.patch['frame']
    expect(tile?.fills).toBeUndefined()
    expect(tile?.border?.color).toBe(
      `color-mix(in srgb, ${ACCENT} 86%, var(--text-primary))`,
    )
    expect(tile?.shadows?.map((shadow) => shadow.color)).toEqual([
      mixTransparent(ACCENT, 18),
      'rgba(0, 0, 0, 0.22)',
      mixTransparent(ACCENT, 42),
    ])
  })

  /** 验证换热器选中与报警变体样式配置。 */
  it('选中那一圈 2px 落在有圆角的方砖上而不是节点根；报警让方砖转危险色、状态点脉冲', () => {
    const style = styleOf('heat-exchanger')
    const selected = variantOf(style, 'selected')
    const tile = shadowsOf(patchOf(selected, 'frame'))
    expect(tile.map((shadow) => shadow.spread)).toEqual([2, 0])
    expect(tile.map((shadow) => shadow.color)).toEqual([
      ACCENT,
      mixTransparent(ACCENT, 45),
    ])
    expect(selected.rootPatch).toEqual({})
    const alarm = variantOf(style, 'alarm')
    expect(alarm.patch['frame']?.border?.color).toBe('var(--state-danger)')
    expect(alarm.patch['frame']?.anim).toEqual({
      kind: 'breathe',
      durationMs: 1000,
    })
    expect(alarm.patch['status-dot']?.anim).toEqual({
      kind: 'pulse',
      durationMs: 1000,
    })
  })

  /** 验证换热器数据槽位顺序、单位与主槽位设置。 */
  it('四个换热字段落成槽位，顺序即行序，primary 是换热温度', () => {
    const style = styleOf('heat-exchanger')
    expect(style.slots.map((slot) => slot.key)).toEqual([
      'temperature_c',
      'flow_m3h',
      'pressure_kpa',
      'status',
    ])
    expect(style.slots.map((slot) => slot.unit)).toEqual([
      '℃',
      'm³/h',
      'kPa',
      '',
    ])
    expect(
      style.slots.filter((slot) => slot.primary).map((slot) => slot.key),
    ).toEqual(['temperature_c'])
    expect(style.slots[3]?.dataType).toBe('enum')
    expect(style.slots[3]?.enumMap).toEqual({})
  })
})

/** 验证文字标注预置样式结构与变体。 */
describe('文字标注（text）', () => {
  /** 验证文字标注身份元数据、尺寸与主题强调色。 */
  it('id / 名字 / 分类 / 尺寸逐值；强调色是唯一一件跟随换肤的', () => {
    const style = styleOf('label')
    expect(style.name).toBe('文字标注')
    expect(style.category).toBe('label')
    expect(style.size).toEqual({ w: 224, h: 50 })
    expect(style.accent).toBe('var(--accent-primary)')
    expect(style.slots).toEqual([])
    expect(style.ports).toEqual([])
  })

  /** 验证文字标注的无框容器与左侧竖色条结构。 */
  it('一条 3px×1em 的竖色条加一段文字，外壳无边框无底色', () => {
    const style = styleOf('label')
    const frame = boxOf(style, 'frame')
    expect(frame.fills).toEqual([])
    expect(frame.border.width).toBe(0)
    expect(frame.border.style).toBe('none')
    expect(frame.shadows).toEqual([])
    expect(frame.layout.gap).toBe(6)
    expect(frame.layout.align).toBe('center')
    expect(frame.children.map((prim) => prim.id)).toEqual([
      'bar',
      'label-natural',
    ])
    const bar = boxOf(style, 'bar')
    expect(bar.size).toEqual({ w: 3, h: '1em' })
    expect(bar.radius).toBe(0)
    expect(bar.fills).toEqual([
      { kind: 'solid', id: 'bar-fill', color: ACCENT, opacity: 1 },
    ])
    expect(bar.shadows.map((shadow) => shadow.blur)).toEqual([6])
    expect(bar.shadows[0]?.color).toBe(ACCENT)
  })

  /** 验证文字标注字体、换行与发光阴影配置。 */
  it('文字 18/600，nowrap 且不挂 title；发光是 5px 45%', () => {
    const text = txtOf(styleOf('label'), 'label-natural')
    expect(text.src).toEqual({ kind: 'label' })
    expect(text.font).toEqual({
      size: 18,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect(text.nowrap).toBe(true)
    expect(text.titleAttr).toBe(false)
    expect(text.shadows.map((shadow) => shadow.blur)).toEqual([5])
    expect(text.shadows[0]?.color).toBe(mixTransparent(ACCENT, 45))
  })

  /** 验证文字标注默认隐藏状态点且显式状态可显示。 */
  it('这一件不画状态点：缺省状态是 hidden，那一档取不到颜色、状态点整枝不渲染', () => {
    const style = styleOf('label')
    expect(style.defaultStatus).toBe('hidden')
    expect(statusColor(style.defaultStatus)).toBeNull()
    const when = boxOf(style, 'status-dot').when
    if (when === null) throw new Error('状态点必须带 when')
    expect(evalCondition(when, ctxWith(null))).toBe(false)
    expect(evalCondition(when, ctxWith('warning'))).toBe(true)
  })

  /** 验证文字标注不包含悬停与选中变体。 */
  it('没有 hover 与选中变体：参考项目那三条规则一条都不落在这一形上', () => {
    const style = styleOf('label')
    expect(style.variants.map((variant) => variant.id)).toEqual([
      'alarm',
      'label-left',
      'label-right',
      'label-inside',
      'badge-shape-square',
      'badge-shape-diamond',
    ])
    expect(style.variants[0]?.patch['status-dot']?.anim).toEqual({
      kind: 'pulse',
      durationMs: 1000,
    })
    expect(style.variants[0]?.rootPatch).toEqual({})
  })
})

/** 验证杂项族两项预置样式满足归一化恒等。 */
describe('两个样式都是已归一化的数据', () => {
  /** 验证全部杂项族样式经归一化后保持不变。 */
  it('过一遍归一化逐字不变', () => {
    expect(TWIN_2D_MISC_STYLES.map((style) => style.id)).toEqual([
      'heat-exchanger',
      'label',
    ])
    for (const style of TWIN_2D_MISC_STYLES) {
      expect(normalizeNodeStyle(structuredClone(style))).toEqual(style)
    }
  })
})
