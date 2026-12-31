/**
 * @fileoverview 预置节点样式汇总测试，验证清单顺序、映射表、子类变体装配、图元标识规范与出厂缩放结果。
 */
import { describe, expect, it } from 'vitest'

import { normalizeNodeStyle } from '../../src/normalizeStyles'
import { TWIN_2D_CIRCUIT_STYLES } from '../../src/presets/circuit'
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
} from '../../src/presets/nodes'
import { TWIN_2D_MISC_STYLES } from '../../src/presets/nodesMisc'
import { TWIN_2D_SOURCE_STYLES } from '../../src/presets/nodesSource'
import { TWIN_2D_TERMINAL_STYLES } from '../../src/presets/nodesTerminal'
import { TWIN_2D_VESSEL_STYLES } from '../../src/presets/nodesVessel'
import {
  TWIN_2D_PRESET_MIN_FONT_SIZE,
  TWIN_2D_PRESET_SCALE,
  TWIN_2D_TIP_SCALE,
  twin2dScaleNodeStyle,
  twin2dShipNodeStyle,
} from '../../src/presets/scale'
import {
  TWIN_2D_SOURCE_SUBTYPE_DEFS,
  TWIN_2D_SUBTYPED_SOURCE_STYLES,
  TWIN_2D_SUBTYPED_TERMINAL_STYLES,
  TWIN_2D_SUBTYPE_TAG_KEY,
  TWIN_2D_TERMINAL_SUBTYPE_DEFS,
} from '../../src/presets/subtypes'
import type { Twin2dNodeStyle } from '../../src/types'
import type { Twin2dPrim } from '../../src/typesPrim'

// 参考内置节点类型标识列表
const REFERENCE_TYPE_IDS = [
  'waste-heat-source',
  'steam-source',
  'air-source',
  'solar-source',
  'water-tank',
  'manifold',
  'bath-terminal',
  'heating-terminal',
  'ac-terminal',
  'heat-exchanger',
  'label',
] as const

// 电路符号节点类型标识列表
const CIRCUIT_IDS = [
  'circuit-resistor',
  'circuit-capacitor',
  'circuit-inductor',
  'circuit-diode',
  'circuit-switch',
  'circuit-ground',
  'circuit-source',
  'circuit-junction',
] as const

/**
 * 提取节点样式列表中的标识列表。
 * @param styles 节点样式列表
 */
function idsOf(styles: readonly Twin2dNodeStyle[]): string[] {
  return styles.map((style) => style.id)
}

/**
 * 扁平化图元树并返回所有图元。
 * @param prims 图元树列表
 */
function flatPrims(prims: readonly Twin2dPrim[]): Twin2dPrim[] {
  const out: Twin2dPrim[] = []
  for (const prim of prims) {
    out.push(prim)
    if (prim.kind === 'box') out.push(...flatPrims(prim.children))
  }
  return out
}

/**
 * 提取节点样式中全部图元的标识列表。
 * @param style 目标节点样式
 */
function primIdsOf(style: Twin2dNodeStyle): string[] {
  return flatPrims(style.prims).map((prim) => prim.id)
}

// 四族设备类节点样式集合
const FOUR_FAMILY_STYLES: readonly Twin2dNodeStyle[] = [
  ...TWIN_2D_SOURCE_STYLES,
  ...TWIN_2D_VESSEL_STYLES,
  ...TWIN_2D_TERMINAL_STYLES,
  ...TWIN_2D_MISC_STYLES,
]

// 四族共用的标准图元标识词表
const SHARED_PRIM_IDS = [
  'body',
  'frame',
  'glyph',
  'icon',
  'label-natural',
  'status-dot',
] as const

// 禁用的旧图元标识同义词列表
const FORBIDDEN_PRIM_ID_SYNONYMS = [
  'dot',
  'icon-glyph',
  'outline',
  'tile',
] as const

const NODE_TYPE_STYLES = TWIN_2D_BUILTIN_NODE_STYLES.slice(0, 11) // 十一种节点类型样式切片

const FRAME_PRIM_ID = 'frame' // 承载边框与选中态的图元标识

/**
 * 对节点样式应用出厂缩放规则。
 * @param style 待缩放的节点样式
 */
function shippedOf(style: Twin2dNodeStyle): Twin2dNodeStyle {
  return twin2dShipNodeStyle(style)
}

/**
 * 读取指定文本图元的字号配置。
 * @param style 目标节点样式
 * @param primId 文本图元标识
 */
function fontSizeOf(style: Twin2dNodeStyle, primId: string): number | null {
  const prim = flatPrims(style.prims).find((one) => one.id === primId)
  if (prim === undefined || prim.kind !== 'txt') return null
  return prim.font.size ?? null
}

const ATTACHED_PRIM_IDS = new Set(['status-dot', 'badge']) // 外挂图元标识集合

const CHROMELESS_STYLE_ID = 'label' // 无边框无底色节点样式标识

/**
 * 判断图元是否承载边框、圆角或描边外观。
 * @param prim 待检查的图元
 */
function carriesChrome(prim: Twin2dPrim): boolean {
  if (prim.kind === 'box') return prim.border.width > 0 || prim.radius !== 0
  if (prim.kind === 'vec') return prim.strokes.length > 0
  return false
}

/**
 * 查找节点样式中首个非外挂的外观承载图元。
 * @param style 目标节点样式
 */
function chromeCarrierOf(style: Twin2dNodeStyle): Twin2dPrim | undefined {
  return flatPrims(style.prims).find(
    (prim) => !ATTACHED_PRIM_IDS.has(prim.id) && carriesChrome(prim),
  )
}

/** 验证预置节点样式清单的数量、顺序与结构。 */
describe('预置节点样式的清单', () => {
  /** 验证清单包含全部节点类型与电路符号。 */
  it('19 条：11 种节点类型接 8 枚电路符号', () => {
    expect(idsOf(TWIN_2D_BUILTIN_NODE_STYLES)).toEqual([
      ...REFERENCE_TYPE_IDS,
      ...CIRCUIT_IDS,
    ])
  })

  /** 验证前十一条样式顺序与参考列表一致。 */
  it('前 11 条的文档序与参考项目的内置类型表逐位一致', () => {
    expect(idsOf(TWIN_2D_BUILTIN_NODE_STYLES).slice(0, 11)).toEqual([
      ...REFERENCE_TYPE_IDS,
    ])
  })

  /** 验证全部预置节点样式标识唯一。 */
  it('id 两两不同——重名会让后一条在查表里静默盖掉前一条', () => {
    const ids = idsOf(TWIN_2D_BUILTIN_NODE_STYLES)

    expect(new Set(ids).size).toBe(ids.length)
  })

  /** 验证五个样式族完整且保持各自顺序。 */
  it('五个族一件不落，且各族内部保持本族的文档序', () => {
    const ids = idsOf(TWIN_2D_BUILTIN_NODE_STYLES)
    const families = [
      idsOf(TWIN_2D_SOURCE_STYLES),
      idsOf(TWIN_2D_VESSEL_STYLES),
      idsOf(TWIN_2D_TERMINAL_STYLES),
      idsOf(TWIN_2D_MISC_STYLES),
      idsOf(TWIN_2D_CIRCUIT_STYLES),
    ]

    expect(families.flat()).toEqual(ids)
  })

  /** 验证每条样式均包含必需的顶层键。 */
  it('每一条都过得了「样式必备的十项」这道形状检查', () => {
    for (const style of TWIN_2D_BUILTIN_NODE_STYLES) {
      expect(Object.keys(style).sort()).toEqual([
        'accent',
        'category',
        'defaultStatus',
        'id',
        'name',
        'outline',
        'ports',
        'prims',
        'size',
        'slots',
        'variants',
      ])
    }
  })
})

/** 验证预置节点样式标识映射表一致性。 */
describe('id → 样式的查表', () => {
  /** 验证映射表条数与清单长度一致。 */
  it('条数与清单一样，一条不多一条不少', () => {
    expect(TWIN_2D_BUILTIN_NODE_STYLE_MAP.size).toBe(
      TWIN_2D_BUILTIN_NODE_STYLES.length,
    )
  })

  /** 验证映射表值为清单中的同一对象引用。 */
  it('每个 id 取到的就是清单里的那一份，不是复制品', () => {
    for (const style of TWIN_2D_BUILTIN_NODE_STYLES) {
      expect(TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(style.id)).toBe(style)
    }
  })

  /** 验证映射表键集合与清单标识序列一致。 */
  it('查表的键集合就是那 19 个 id', () => {
    expect([...TWIN_2D_BUILTIN_NODE_STYLE_MAP.keys()]).toEqual(
      idsOf(TWIN_2D_BUILTIN_NODE_STYLES),
    )
  })

  /** 验证未注册标识查询返回 undefined。 */
  it('没登记的 id 取到 undefined，不给兜底样式', () => {
    expect(TWIN_2D_BUILTIN_NODE_STYLE_MAP.get('no-such-style')).toBeUndefined()
  })
})

/** 验证源与末端族接入的是包含子类变体的样式。 */
describe('进汇总的是带子类变体的那一份', () => {
  /** 验证源类样式与缩放后的子类样式集合一致。 */
  it('四个源类样式逐个取自 TWIN_2D_SUBTYPED_SOURCE_STYLES，出厂前过一道缩放', () => {
    for (const [index, style] of TWIN_2D_SUBTYPED_SOURCE_STYLES.entries()) {
      expect(TWIN_2D_BUILTIN_NODE_STYLES[index]).toEqual(shippedOf(style))
    }
  })

  /** 验证末端样式与缩放后的子类样式集合一致。 */
  it('三个末端样式逐个取自 TWIN_2D_SUBTYPED_TERMINAL_STYLES，出厂前过一道缩放', () => {
    for (const [index, style] of TWIN_2D_SUBTYPED_TERMINAL_STYLES.entries()) {
      expect(TWIN_2D_BUILTIN_NODE_STYLES[6 + index]).toEqual(shippedOf(style))
    }
  })

  /** 验证源类样式的子类、交互与外挂变体顺序。 */
  it('四个源类各带 4 条子类变体，排在交互态之前；三条名位变体排在最后', () => {
    for (const id of REFERENCE_TYPE_IDS.slice(0, 4)) {
      const style = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(id)

      expect(style?.variants.slice(0, 4).map((one) => one.id)).toEqual(
        TWIN_2D_SOURCE_SUBTYPE_DEFS.map((def) => `subtype-${def.id}`),
      )
      expect(style?.variants.slice(4).map((one) => one.id)).toEqual([
        'hover',
        'selected',
        'alarm',
        'label-left',
        'label-right',
        'label-inside',
        'badge-shape-square',
        'badge-shape-diamond',
      ])
    }
  })

  /** 验证末端样式的子类、交互与外挂变体顺序。 */
  it('三个末端各带 3 条子类变体，排在交互态之前；三条名位变体排在最后', () => {
    for (const id of REFERENCE_TYPE_IDS.slice(6, 9)) {
      const style = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(id)

      expect(style?.variants.slice(0, 3).map((one) => one.id)).toEqual(
        TWIN_2D_TERMINAL_SUBTYPE_DEFS.map((def) => `subtype-${def.id}`),
      )
      expect(style?.variants.slice(3).map((one) => one.id)).toEqual([
        'hover',
        'selected',
        'alarm',
        'label-left',
        'label-right',
        'label-inside',
        'badge-shape-square',
        'badge-shape-diamond',
      ])
    }
  })

  /** 验证全部子类变体均匹配子类标签键。 */
  it('25 条子类变体全部认 tags.subtype 这一个键', () => {
    const conditions = TWIN_2D_BUILTIN_NODE_STYLES.flatMap((style) =>
      style.variants
        .filter((one) => one.id.startsWith('subtype-'))
        .map((one) => one.when),
    )

    expect(conditions.length).toBe(25)
    for (const when of conditions) {
      expect(when.kind).toBe('tag')
      expect(when.kind === 'tag' ? when.key : '').toBe(TWIN_2D_SUBTYPE_TAG_KEY)
    }
  })

  /** 验证容器与杂项族仅经缩放且无子类变体。 */
  it('容器、换热与标注两族原样进来（只过缩放），一条子类变体都不带', () => {
    const untouched = [...TWIN_2D_VESSEL_STYLES, ...TWIN_2D_MISC_STYLES]

    for (const style of untouched) {
      expect(TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(style.id)).toEqual(
        shippedOf(style),
      )
      expect(
        style.variants.filter((one) => one.id.startsWith('subtype-')),
      ).toEqual([])
    }
  })

  /** 验证电路符号族保持原对象引用且未经缩放。 */
  it('电路符号那一族不过缩放：查表取到的就是本族那一份对象', () => {
    for (const style of TWIN_2D_CIRCUIT_STYLES) {
      expect(TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(style.id)).toBe(style)
      expect(
        style.variants.filter((one) => one.id.startsWith('subtype-')),
      ).toEqual([])
    }
  })
})

/** 验证四族样式共享统一的图元标识词表。 */
describe('四族共用同一套图元 id 词表', () => {
  /** 验证四族样式不含禁用旧标识同义词。 */
  it('两个同义词一族都不许出现：状态点只叫 status-dot、图标 sprite 只叫 glyph', () => {
    for (const style of FOUR_FAMILY_STYLES) {
      const ids = primIdsOf(style)

      for (const banned of FORBIDDEN_PRIM_ID_SYNONYMS) {
        expect(ids).not.toContain(banned)
      }
    }
  })

  /** 验证四族样式各包含一个状态点图元。 */
  it('十个样式各带一枚 status-dot，`hidden` 那一档也带着（摘不摘由 when 决定）', () => {
    for (const style of FOUR_FAMILY_STYLES) {
      expect(primIdsOf(style).filter((id) => id === 'status-dot')).toEqual([
        'status-dot',
      ])
    }
  })

  /** 验证四族内所有图标图元均使用标准标识。 */
  it('每一枚 sprite 图元不是 icon 就是 glyph，没有第三个叫法', () => {
    const sprites = FOUR_FAMILY_STYLES.flatMap((style) =>
      flatPrims(style.prims).filter((prim) => prim.kind === 'ico'),
    )

    expect(sprites.length).toBeGreaterThan(0)
    for (const prim of sprites) {
      expect(['icon', 'glyph']).toContain(prim.id)
    }
  })

  /** 验证共用词表中的所有标识均有样式使用。 */
  it('四族共用的那六个名字，每一个都真有样式在用', () => {
    const all = new Set(FOUR_FAMILY_STYLES.flatMap(primIdsOf))

    for (const id of SHARED_PRIM_IDS) expect(all.has(id)).toBe(true)
  })

  /** 验证所有变体补丁键均对应本样式内的现有图元。 */
  it('十九个样式的每一条变体补丁都指得到本样式里的一枚图元', () => {
    for (const style of TWIN_2D_BUILTIN_NODE_STYLES) {
      const ids = new Set(primIdsOf(style))

      for (const variant of style.variants) {
        for (const key of Object.keys(variant.patch)) {
          expect([style.id, key, ids.has(key)]).toEqual([style.id, key, true])
        }
      }
    }
  })
})

/** 验证 frame 图元作为统一的外观承载角色。 */
describe('frame 是承载边框 / 圆角 / 选中态的那一枚', () => {
  /** 验证十一种节点样式均包含且仅包含一个 frame 图元。 */
  it('十一种节点样式各带一枚 frame，一枚不多一枚不少', () => {
    for (const style of NODE_TYPE_STYLES) {
      const frames = primIdsOf(style).filter((id) => id === FRAME_PRIM_ID)

      expect([style.id, frames]).toEqual([style.id, [FRAME_PRIM_ID]])
    }
  })

  /** 验证除无框样式外外观属性均由 frame 承载。 */
  it('边框 / 圆角 / 描边这三样，每一种样式里都由 frame 那一枚扛着', () => {
    for (const style of NODE_TYPE_STYLES) {
      const carrier = chromeCarrierOf(style)
      const want = style.id === CHROMELESS_STYLE_ID ? null : FRAME_PRIM_ID

      expect([style.id, carrier?.id ?? null]).toEqual([style.id, want])
    }
  })

  /** 验证选中变体补丁仅作用于 frame 图元。 */
  it('带选中态的那十种，选中补丁只落在 frame 上', () => {
    const selected = NODE_TYPE_STYLES.map((style) => ({
      id: style.id,
      variant: style.variants.find((one) => one.id === 'selected'),
    })).filter((entry) => entry.variant !== undefined)

    expect(selected.length).toBe(10)
    for (const entry of selected) {
      const keys = Object.keys(entry.variant?.patch ?? {})

      expect([entry.id, keys]).toEqual([entry.id, [FRAME_PRIM_ID]])
    }
  })

  /** 验证换热器外层 shell 图元仅用于居中且不承载外观。 */
  it('换热器那枚只做居中的壳叫 shell，它一格观感都不承载', () => {
    const style = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get('heat-exchanger')
    const shell = style?.prims[0]

    expect(shell?.id).toBe('shell')
    expect(shell === undefined ? true : carriesChrome(shell)).toBe(false)
    expect(
      shell?.kind === 'box' ? shell.children.map((prim) => prim.id) : [],
    ).toEqual([FRAME_PRIM_ID])
  })
})

/** 验证出厂缩放规则及电路符号豁免策略。 */
describe('出厂尺度：设备族整体缩一档、电路符号不缩', () => {
  /** 验证缩放比例与最小字号常量取值。 */
  it('缩放档与字号地板是两个具名常量，迁移脚本读的就是它们', () => {
    expect(TWIN_2D_PRESET_SCALE).toBe(0.75)
    expect(TWIN_2D_PRESET_MIN_FONT_SIZE).toBe(12)
  })

  /** 验证十一种节点类型的出厂尺寸表。 */
  it('十一种节点类型的出厂尺寸', () => {
    const sizes = NODE_TYPE_STYLES.map((style) => [
      style.id,
      style.size.w,
      style.size.h,
    ])

    expect(sizes).toEqual([
      ['waste-heat-source', 168, 93],
      ['steam-source', 168, 93],
      ['air-source', 168, 93],
      ['solar-source', 168, 93],
      ['water-tank', 147, 105],
      ['manifold', 168, 95],
      ['bath-terminal', 147, 84],
      ['heating-terminal', 147, 84],
      ['ac-terminal', 147, 84],
      ['heat-exchanger', 116, 116],
      ['label', 168, 38],
    ])
  })

  /** 验证八枚电路符号尺寸保持不变。 */
  it('八枚电路符号的尺寸一格不动', () => {
    const sizes = TWIN_2D_BUILTIN_NODE_STYLES.slice(11).map((style) => [
      style.id,
      style.size.w,
      style.size.h,
    ])

    expect(sizes).toEqual([
      ['circuit-resistor', 40, 20],
      ['circuit-capacitor', 40, 20],
      ['circuit-inductor', 40, 20],
      ['circuit-diode', 40, 20],
      ['circuit-switch', 40, 20],
      ['circuit-ground', 24, 20],
      ['circuit-source', 32, 40],
      ['circuit-junction', 6, 6],
    ])
  })

  /** 验证节点显示名与主读数的出厂字号。 */
  it('显示名与主读数的出厂字号', () => {
    const rows = [
      ['waste-heat-source', 'label-natural', 13.5],
      ['waste-heat-source', 'output-value', 21],
      ['water-tank', 'reading', 22.5],
      ['manifold', 'reading', 22.5],
      ['bath-terminal', 'value', 24],
      ['heat-exchanger', 'label-natural', 12.75],
      ['label', 'label-natural', 13.5],
    ] as const

    for (const [styleId, primId, want] of rows) {
      const style = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(styleId)

      expect([styleId, primId, style && fontSizeOf(style, primId)]).toEqual([
        styleId,
        primId,
        want,
      ])
    }
  })

  /** 验证所有文本图元字号均不低于最小字号下限。 */
  it('字号缩到地板为止，没有一枚跌破 12px', () => {
    const sizes = TWIN_2D_BUILTIN_NODE_STYLES.flatMap((style) =>
      flatPrims(style.prims)
        .filter((prim) => prim.kind === 'txt')
        .map((prim) => prim.font.size ?? TWIN_2D_PRESET_MIN_FONT_SIZE),
    )

    const source = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get('waste-heat-source')

    expect(sizes.length).toBeGreaterThan(0)
    expect(sizes.filter((size) => size < TWIN_2D_PRESET_MIN_FONT_SIZE)).toEqual(
      [],
    )
    expect(source && fontSizeOf(source, 'badge-text')).toBe(
      TWIN_2D_PRESET_MIN_FONT_SIZE,
    )
  })

  /** 验证全部缩放后样式满足归一化恒等。 */
  it('十九条缩完仍过得了归一化的恒等', () => {
    for (const style of TWIN_2D_BUILTIN_NODE_STYLES) {
      expect(normalizeNodeStyle(structuredClone(style))).toEqual(style)
    }
  })
})

/** 验证悬浮卡在出厂缩放基础上进一步放大。 */
describe('悬浮卡在出厂尺度上再放大一档', () => {
  const source = TWIN_2D_SUBTYPED_SOURCE_STYLES[0]
  if (source === undefined) throw new Error('源类样式是空的')
  const base = twin2dScaleNodeStyle(source, TWIN_2D_PRESET_SCALE)
  const shipped = twin2dShipNodeStyle(source)

  /**
   * 查找样式中指定标识的图元，缺失时抛出错误。
   * @param style 目标节点样式
   * @param id 图元标识
   */
  function primOf(style: Twin2dNodeStyle, id: string): Twin2dPrim {
    const prim = flatPrims(style.prims).find((one) => one.id === id)
    if (prim === undefined) throw new Error(`缺图元 ${id}`)
    return prim
  }

  /** 验证悬浮卡字号与最小宽度按放大倍数递增。 */
  it('卡片字号与最小宽度按倍数放大', () => {
    expect(fontSizeOf(shipped, 'tip-title')).toBe(
      (fontSizeOf(base, 'tip-title') ?? 0) * TWIN_2D_TIP_SCALE,
    )
    const tip = primOf(shipped, 'energy-tip')
    const baseTip = primOf(base, 'energy-tip')
    expect(tip.minWidth).toBe(Number(baseTip.minWidth) * TWIN_2D_TIP_SCALE)
  })

  /**
   * 读取悬停变体中悬浮卡补丁的顶部偏移量。
   * @param style 目标节点样式
   */
  function hoverTipTop(style: Twin2dNodeStyle): unknown {
    const at = style.variants.find((one) => one.id === 'hover')?.patch[
      'energy-tip'
    ]?.at
    if (at?.kind !== 'abs') throw new Error('hover 补丁没有卡片落点')
    return at.top
  }

  /** 验证悬停补丁中悬浮卡的定位偏移同步放大。 */
  it('hover 补丁里卡片的落点一起放大', () => {
    expect(hoverTipTop(shipped)).toBe(
      Number(hoverTipTop(base)) * TWIN_2D_TIP_SCALE,
    )
  })

  /** 验证外框尺寸、节点尺寸及外框悬停补丁不受悬浮卡放大影响。 */
  it('节点外框、盒尺寸与外框的 hover 补丁不动', () => {
    const hover = shipped.variants.find((one) => one.id === 'hover')
    const baseHover = base.variants.find((one) => one.id === 'hover')
    expect(hover?.patch['frame']).toEqual(baseHover?.patch['frame'])
    expect(primOf(shipped, 'frame')).toEqual(primOf(base, 'frame'))
    expect(shipped.size).toEqual(base.size)
  })
})
