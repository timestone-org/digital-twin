/**
 * @fileoverview 校验源类与末端类全部子类变体组合的图标与强调色覆盖、变体顺序、自定义标签兼容性及覆盖优先级规则。
 */
import { describe, expect, it } from 'vitest'

import { TWIN_2D_SPRITE_IDS } from '../../src/kinds'
import { normalizeCondition } from '../../src/normalizeExprs'
import { normalizeTags } from '../../src/normalizeNodes'
import { normalizeVariant } from '../../src/normalizeStyles'
import { TWIN_2D_SOURCE_STYLES } from '../../src/presets/nodesSource'
import { TWIN_2D_TERMINAL_STYLES } from '../../src/presets/nodesTerminal'
import {
  TWIN_2D_SOURCE_GLYPH_PRIM_ID,
  TWIN_2D_SOURCE_SUBTYPE_DEFS,
  TWIN_2D_SUBTYPED_SOURCE_STYLES,
  TWIN_2D_SUBTYPED_TERMINAL_STYLES,
  TWIN_2D_SUBTYPE_TAG_KEY,
  TWIN_2D_TERMINAL_GLYPH_PRIM_ID,
  TWIN_2D_TERMINAL_SUBTYPE_DEFS,
  twin2dSubtypeVariant,
  twin2dWithSubtypes,
} from '../../src/presets/subtypes'
import { applyVariants } from '../../src/variants'
import type { Twin2dNodeStyle, Twin2dVariant } from '../../src/types'
import type { Twin2dPrim } from '../../src/typesPrim'
import type { Twin2dSubtypeDef } from '../../src/presets/subtypes'
import type { Twin2dVariantCtx } from '../../src/variants'

/**
 * 在图元树中按标识递归查找图元。
 * @param prims 待遍历的图元列表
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
 * 获取指定图标图元引用的精灵资源标识。
 * @param prims 待查找的图元列表
 * @param primId 图标图元标识
 */
function spriteAt(prims: readonly Twin2dPrim[], primId: string): string {
  const prim = walk(prims, primId)
  if (prim === null) throw new Error(`图元树里没有 ${primId}`)
  if (prim.kind !== 'ico') throw new Error(`${primId} 不是 ico`)
  if (prim.src.kind !== 'sprite') throw new Error(`${primId} 挂的不是 sprite`)
  return prim.src.id
}

/**
 * 构造仅包含子类标签的变体求值上下文。
 * @param value 子类标签取值
 */
function tagCtx(value: string): Twin2dVariantCtx {
  return {
    states: new Set(),
    status: null,
    tags: new Map([[TWIN_2D_SUBTYPE_TAG_KEY, value]]),
    slots: new Map(),
    fields: new Map(),
  }
}

/** 构造无状态、无标签的空变体求值上下文。 */
function bareCtx(): Twin2dVariantCtx {
  return {
    states: new Set(),
    status: null,
    tags: new Map(),
    slots: new Map(),
    fields: new Map(),
  }
}

/**
 * 按标识在样式列表中查找节点样式，缺失时抛出错误。
 * @param styles 节点样式列表
 * @param id 样式标识
 */
function styleOf(
  styles: readonly Twin2dNodeStyle[],
  id: string,
): Twin2dNodeStyle {
  const hit = styles.find((style) => style.id === id)
  if (hit === undefined) throw new Error(`没有预置样式 ${id}`)
  return hit
}

/** 带子类变体的测试对象描述。 */
interface Subject {
  styleId: string
  style: Twin2dNodeStyle
  glyphPrimId: string
  baseSprite: string
}

/**
 * 将带子类变体的样式与原始样式配对构建测试对象列表。
 * @param subtyped 附加子类变体后的样式列表
 * @param raw 原始样式列表
 * @param glyphPrimId 图标图元标识
 */
function subjectsOf(
  subtyped: readonly Twin2dNodeStyle[],
  raw: readonly Twin2dNodeStyle[],
  glyphPrimId: string,
): Subject[] {
  return subtyped.map((style) => ({
    styleId: style.id,
    style,
    glyphPrimId,
    baseSprite: spriteAt(styleOf(raw, style.id).prims, glyphPrimId),
  }))
}

// 源类样式测试对象列表
const SOURCE_SUBJECTS = subjectsOf(
  TWIN_2D_SUBTYPED_SOURCE_STYLES,
  TWIN_2D_SOURCE_STYLES,
  TWIN_2D_SOURCE_GLYPH_PRIM_ID,
)
// 末端类样式测试对象列表
const TERMINAL_SUBJECTS = subjectsOf(
  TWIN_2D_SUBTYPED_TERMINAL_STYLES,
  TWIN_2D_TERMINAL_STYLES,
  TWIN_2D_TERMINAL_GLYPH_PRIM_ID,
)
const ALL_SUBJECTS = [...SOURCE_SUBJECTS, ...TERMINAL_SUBJECTS] // 全部带子类样式的测试对象

/** 单个样式与单条子类定义的组合测试项。 */
interface Combo extends Subject {
  subtypeId: string
  def: Twin2dSubtypeDef
}

/**
 * 计算样式测试对象与子类定义的笛卡尔积组合列表。
 * @param subjects 测试对象列表
 * @param defs 子类定义列表
 */
function combosOf(
  subjects: readonly Subject[],
  defs: readonly Twin2dSubtypeDef[],
): Combo[] {
  return subjects.flatMap((subject) =>
    defs.map((def) => ({ ...subject, subtypeId: def.id, def })),
  )
}

const SOURCE_COMBOS = combosOf(SOURCE_SUBJECTS, TWIN_2D_SOURCE_SUBTYPE_DEFS) // 源类全部子类组合
// 末端类全部子类组合
const TERMINAL_COMBOS = combosOf(
  TERMINAL_SUBJECTS,
  TWIN_2D_TERMINAL_SUBTYPE_DEFS,
)
const ALL_COMBOS = [...SOURCE_COMBOS, ...TERMINAL_COMBOS] // 全部子类组合列表

/** 验证子类变体的组合数量、变体增量与条件形状。 */
describe('子类那一层的规模', () => {
  /** 验证源类与末端类子类组合总数。 */
  it('4 源类 × 4 源子类 = 16、3 末端类 × 3 末端子类 = 9，合计 25 种组合', () => {
    expect([SOURCE_COMBOS.length, TERMINAL_COMBOS.length]).toEqual([16, 9])
    expect(ALL_COMBOS.length).toBe(25)
  })

  /** 验证子类组合以变体形式附加到基础样式上。 */
  it('落成的是 7 个样式上的 25 条变体，不是 25 个样式', () => {
    const after = ALL_SUBJECTS.reduce(
      (sum, subject) => sum + subject.style.variants.length,
      0,
    )
    const before = [
      ...TWIN_2D_SOURCE_STYLES,
      ...TWIN_2D_TERMINAL_STYLES,
    ].reduce((sum, style) => sum + style.variants.length, 0)

    expect(ALL_SUBJECTS.length).toBe(7)
    expect(after - before).toBe(25)
  })

  /** 验证每条子类变体使用单值标签匹配条件。 */
  it('每条子类变体的条件都是 `tag` 一档、键都是 subtype、取值集合各只有一个', () => {
    const defs = [
      ...TWIN_2D_SOURCE_SUBTYPE_DEFS,
      ...TWIN_2D_TERMINAL_SUBTYPE_DEFS,
    ]

    expect(defs.map((def) => twin2dSubtypeVariant(def, 'x').when)).toEqual(
      defs.map((def) => ({
        kind: 'tag',
        key: TWIN_2D_SUBTYPE_TAG_KEY,
        in: [def.id],
      })),
    )
  })

  /** 验证基础预置样式自身不包含子类变体。 */
  it('那两批样式自己一条子类变体都没有，25 条都出自这一份数据', () => {
    const ids = [...TWIN_2D_SOURCE_STYLES, ...TWIN_2D_TERMINAL_STYLES].flatMap(
      (style) => style.variants.map((variant) => variant.id),
    )

    expect(ids.filter((id) => id.startsWith('subtype-'))).toEqual([])
  })
})

/** 验证全部子类组合应用变体后的图标与强调色结果。 */
describe('25 种组合逐条', () => {
  /** 验证指定子类标签触发后图标与强调色的覆盖结果。 */
  it.each(ALL_COMBOS)('$styleId 打上 subtype=$subtypeId', (combo) => {
    const hit = applyVariants(
      combo.style.prims,
      combo.style.variants,
      tagCtx(combo.subtypeId),
    )

    expect(spriteAt(hit.prims, combo.glyphPrimId)).toBe(combo.def.sprite)
    expect(hit.root.accent ?? null).toBe(combo.def.accent)
  })

  /** 验证未设置子类标签时保持默认图标与强调色。 */
  it.each(ALL_SUBJECTS)(
    '$styleId 不打 subtype 时用的是类型自带的那枚图标、也不覆盖强调色',
    (subject) => {
      const bare = applyVariants(
        subject.style.prims,
        subject.style.variants,
        bareCtx(),
      )

      expect(spriteAt(bare.prims, subject.glyphPrimId)).toBe(subject.baseSprite)
      expect(bare.root.accent).toBeUndefined()
    },
  )

  /** 验证各组合中图标实际变化与保持同族的数量分布。 */
  it('25 条里 18 条真换了图标，另 7 条是「类型与子类同族」的对角线', () => {
    const same = ALL_COMBOS.filter(
      (combo) => combo.def.sprite === combo.baseSprite,
    )

    expect(ALL_COMBOS.length - same.length).toBe(18)
    expect(same.map((combo) => [combo.styleId, combo.subtypeId])).toEqual([
      ['waste-heat-source', 'waste-heat'],
      ['steam-source', 'steam'],
      ['air-source', 'air-energy'],
      ['solar-source', 'solar'],
      ['bath-terminal', 'shower'],
      ['heating-terminal', 'heating'],
      ['ac-terminal', 'hvac'],
    ])
  })

  /** 验证所有子类引用的图标标识均已注册。 */
  it('25 条换上去的 sprite id 全在 TWIN_2D_SPRITE_IDS 里', () => {
    const known = new Set<string>(TWIN_2D_SPRITE_IDS)

    expect(
      ALL_COMBOS.map((combo) => combo.def.sprite).filter(
        (id) => !known.has(id),
      ),
    ).toEqual([])
  })

  /** 验证四个源子类定义的图标与强调色取值。 */
  it('源子类的四个强调色逐值等于参考项目 SOURCE_CLASS_COLOR 那四个 --chart-series-*', () => {
    expect(
      TWIN_2D_SOURCE_SUBTYPE_DEFS.map((def) => [
        def.id,
        def.sprite,
        def.accent,
      ]),
    ).toEqual([
      ['waste-heat', 'ico-src-waste-heat', '#62ff8a'],
      ['solar', 'ico-src-solar', '#2fe9ff'],
      ['air-energy', 'ico-src-air-source', '#ff9b54'],
      ['steam', 'ico-src-steam', '#ff5c7a'],
    ])
  })

  /** 验证三个末端子类仅替换图标而不覆盖强调色。 */
  it('末端子类换的只有图标，三条 accent 全是 null', () => {
    expect(
      TWIN_2D_TERMINAL_SUBTYPE_DEFS.map((def) => [
        def.id,
        def.sprite,
        def.accent,
      ]),
    ).toEqual([
      ['shower', 'ico-term-shower', null],
      ['hvac', 'ico-term-ac', null],
      ['heating', 'ico-term-radiator', null],
    ])
  })
})

/** 验证子类变体位于交互态及后续变体之前的顺序约束。 */
describe('子类变体排在交互态之前', () => {
  /** 验证源类样式中子类变体与其余变体的顺序。 */
  it('源类样式的变体序是「4 条子类 → hover → selected → alarm → 3 条名位」', () => {
    const style = styleOf(TWIN_2D_SUBTYPED_SOURCE_STYLES, 'waste-heat-source')

    expect(style.variants.map((variant) => variant.id)).toEqual([
      'subtype-waste-heat',
      'subtype-solar',
      'subtype-air-energy',
      'subtype-steam',
      'hover',
      'selected',
      'alarm',
      'label-left',
      'label-right',
      'label-inside',
      'badge-shape-square',
      'badge-shape-diamond',
    ])
  })

  /** 验证末端类样式中子类变体与其余变体的顺序。 */
  it('末端样式的变体序是「3 条子类 → hover → selected → alarm → 3 条名位」', () => {
    const style = styleOf(TWIN_2D_SUBTYPED_TERMINAL_STYLES, 'ac-terminal')

    expect(style.variants.map((variant) => variant.id)).toEqual([
      'subtype-shower',
      'subtype-hvac',
      'subtype-heating',
      'hover',
      'selected',
      'alarm',
      'label-left',
      'label-right',
      'label-inside',
      'badge-shape-square',
      'badge-shape-diamond',
    ])
  })

  /** 验证子类与悬停变体同时命中时各根节点补丁字段合并生效。 */
  it('子类与 hover 同时命中时两份根补丁并存：accent 归子类、抬升缩放归 hover', () => {
    const style = styleOf(TWIN_2D_SUBTYPED_SOURCE_STYLES, 'steam-source')
    const ctx: Twin2dVariantCtx = {
      ...tagCtx('solar'),
      states: new Set(['hover']),
    }

    const hit = applyVariants(style.prims, style.variants, ctx)

    expect(hit.root).toEqual({
      accent: '#2fe9ff',
      lift: 3,
      scale: 1.025,
      z: 30,
    })
    expect(spriteAt(hit.prims, TWIN_2D_SOURCE_GLYPH_PRIM_ID)).toBe(
      'ico-src-solar',
    )
  })
})

/** 验证标签键与取值不做白名单限制且支持自定义子类变体。 */
describe('tag 的键与值不做白名单', () => {
  /** 验证自定义标签值经归一化后原样保留并去除首尾空白。 */
  it('自造的子类值原样留在 tags 里，不被归一化丢掉', () => {
    const tags = normalizeTags({
      [TWIN_2D_SUBTYPE_TAG_KEY]: '  地源热泵  ',
      phase: 'L1',
      voltage: '10kV',
    })

    expect(tags).toEqual({
      [TWIN_2D_SUBTYPE_TAG_KEY]: '地源热泵',
      phase: 'L1',
      voltage: '10kV',
    })
  })

  /** 验证自定义键名的标签条件经归一化后原样保留。 */
  it('自造的 tag 条件归一化后原样保留，键也不必是 subtype', () => {
    const cond = normalizeCondition({
      kind: 'tag',
      key: 'voltage',
      in: ['10kV', '35kV'],
    })

    expect(cond).toEqual({ kind: 'tag', key: 'voltage', in: ['10kV', '35kV'] })
  })

  /** 验证基于自定义子类值配置的变体可正常匹配生效。 */
  it('用户拿自造的子类值配一条变体，照样命中', () => {
    const mine: Twin2dSubtypeDef = {
      id: '地源热泵',
      label: '地源热泵',
      sprite: 'ico-vsl-manifold',
      accent: '#123456',
    }
    const style = twin2dWithSubtypes(
      styleOf(TWIN_2D_SUBTYPED_SOURCE_STYLES, 'air-source'),
      [mine],
      TWIN_2D_SOURCE_GLYPH_PRIM_ID,
    )

    const hit = applyVariants(style.prims, style.variants, tagCtx('地源热泵'))

    expect(spriteAt(hit.prims, TWIN_2D_SOURCE_GLYPH_PRIM_ID)).toBe(
      'ico-vsl-manifold',
    )
    expect(hit.root.accent).toBe('#123456')
  })

  /** 验证自定义子类变体经归一化后保持不变。 */
  it('自造的那条变体过得了 normalizeVariant，不会在落库回读时蒸发', () => {
    const mine: Twin2dSubtypeDef = {
      id: '地源热泵',
      label: '地源热泵',
      sprite: 'ico-vsl-tank',
      accent: '#abcdef',
    }
    const raw = twin2dSubtypeVariant(mine, TWIN_2D_SOURCE_GLYPH_PRIM_ID)

    expect(normalizeVariant(raw)).toEqual(raw)
  })
})

/** 验证多条标签变体同时命中时的顺序覆盖优先级。 */
describe('同一样式上两条 tag 变体都命中', () => {
  /** 构造两条匹配条件相同但补丁不同的测试变体。 */
  function twinVariants(): [Twin2dVariant, Twin2dVariant] {
    const when: Twin2dVariant['when'] = {
      kind: 'tag',
      key: TWIN_2D_SUBTYPE_TAG_KEY,
      in: ['solar'],
    }
    return [
      {
        id: 'earlier',
        when,
        patch: {
          [TWIN_2D_SOURCE_GLYPH_PRIM_ID]: {
            src: { kind: 'sprite', id: 'ico-tap' },
          },
        },
        rootPatch: { accent: '#111111' },
      },
      {
        id: 'later',
        when,
        patch: {
          [TWIN_2D_SOURCE_GLYPH_PRIM_ID]: {
            src: { kind: 'sprite', id: 'ico-hx' },
          },
        },
        rootPatch: { accent: '#222222' },
      },
    ]
  }

  const BASE = styleOf(TWIN_2D_SUBTYPED_SOURCE_STYLES, 'solar-source')

  /** 验证靠后的变体覆盖靠前变体的图元与根节点补丁。 */
  it('文档序在后的赢——图元补丁与根补丁两处都是', () => {
    const [earlier, later] = twinVariants()

    const hit = applyVariants(
      BASE.prims,
      [...BASE.variants, earlier, later],
      tagCtx('solar'),
    )

    expect(spriteAt(hit.prims, TWIN_2D_SOURCE_GLYPH_PRIM_ID)).toBe('ico-hx')
    expect(hit.root.accent).toBe('#222222')
  })

  /** 验证交换变体顺序后胜出的补丁随之交换。 */
  it('把两条掉个个儿，赢的就换成另一条——证明比的是序，不是别的', () => {
    const [earlier, later] = twinVariants()

    const hit = applyVariants(
      BASE.prims,
      [...BASE.variants, later, earlier],
      tagCtx('solar'),
    )

    expect(spriteAt(hit.prims, TWIN_2D_SOURCE_GLYPH_PRIM_ID)).toBe('ico-tap')
    expect(hit.root.accent).toBe('#111111')
  })

  /** 验证内置子类变体位于后部追加变体之前并可被其覆盖。 */
  it('内置那条排在前面，所以用户后加的那条盖得住内置子类', () => {
    const ids = BASE.variants.map((variant) => variant.id)
    const [earlier] = twinVariants()

    const hit = applyVariants(
      BASE.prims,
      [...BASE.variants, earlier],
      tagCtx('solar'),
    )

    expect(ids.indexOf('subtype-solar')).toBeLessThan(ids.indexOf('hover'))
    expect(hit.root.accent).toBe('#111111')
  })
})
