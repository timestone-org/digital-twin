/**
 * @fileoverview 预置节点外挂件测试，验证角标、外置显示名、显示条件与归一化恒等性。
 */
import { describe, expect, it } from 'vitest'

import { normalizeNodeStyle } from '../../src/normalizeStyles'
import { normalizePrim, normalizePrimPatch } from '../../src/normalizePrims'
import {
  TWIN_2D_BADGE_PRIM_ID,
  TWIN_2D_BADGE_SHAPE_VARIANTS,
  TWIN_2D_LABEL_OUTER_PRIM_ID,
  TWIN_2D_LABEL_VARIANTS,
  badgePrim,
  labelOuterPrim,
  twin2dChromePrims,
  twin2dWithChrome,
} from '../../src/presets/chrome'
import { TWIN_2D_MISC_STYLES } from '../../src/presets/nodesMisc'
import { TWIN_2D_SOURCE_STYLES } from '../../src/presets/nodesSource'
import { TWIN_2D_TERMINAL_STYLES } from '../../src/presets/nodesTerminal'
import { TWIN_2D_VESSEL_STYLES } from '../../src/presets/nodesVessel'
import { evalCondition } from '../../src/variants'
import type { Twin2dLabelPos, Twin2dNodeField } from '../../src/kinds'
import type { Twin2dNodeStyle } from '../../src/types'
import type { Twin2dPrim } from '../../src/typesPrim'
import type { Twin2dVariantCtx } from '../../src/variants'

// 全部十一项预置节点样式集合
const ALL_STYLES: readonly Twin2dNodeStyle[] = [
  ...TWIN_2D_SOURCE_STYLES,
  ...TWIN_2D_VESSEL_STYLES,
  ...TWIN_2D_TERMINAL_STYLES,
  ...TWIN_2D_MISC_STYLES,
]

// 全部显示名位置枚举
const POSITIONS: readonly Twin2dLabelPos[] = [
  'bottom',
  'top',
  'left',
  'right',
  'inside',
  'hidden',
]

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
 * 构造仅包含单个节点字段的变体求值上下文。
 * @param key 节点字段名
 * @param value 节点字段值
 */
function fieldCtx(key: Twin2dNodeField, value: string): Twin2dVariantCtx {
  return {
    states: new Set(),
    status: null,
    tags: new Map(),
    slots: new Map(),
    fields: new Map([[key, value]]),
  }
}

/**
 * 获取指定显示名位置下实际显示的标签图元标识列表。
 * @param style 目标节点样式
 * @param pos 显示名位置值
 */
function shownLabels(style: Twin2dNodeStyle, pos: string): string[] {
  const ctx = fieldCtx('labelPos', pos)
  return [TWIN_2D_LABEL_OUTER_PRIM_ID, 'label-natural'].filter((id) => {
    const prim = walk(style.prims, id)
    return prim !== null && prim.when !== null && evalCondition(prim.when, ctx)
  })
}

/** 验证所有预置样式均挂载外挂图元与关联变体。 */
describe('两枚外挂件挂在每一份预置样式上', () => {
  /** 验证全部样式末尾均包含角标与外置显示名图元。 */
  it('十一份样式各带一枚角标与一枚外置显示名，且排在自己那批图元之后', () => {
    expect(ALL_STYLES).toHaveLength(11)
    for (const style of ALL_STYLES) {
      const ids = style.prims.map((prim) => prim.id)

      expect([style.id, ids.slice(-2)]).toEqual([
        style.id,
        [TWIN_2D_BADGE_PRIM_ID, TWIN_2D_LABEL_OUTER_PRIM_ID],
      ])
    }
  })

  /** 验证全部样式末尾均包含名位与角标形状变体。 */
  it('十一份样式各带三条名位变体与两条角标形状变体，且排在自己那批变体之后', () => {
    for (const style of ALL_STYLES) {
      const ids = style.variants.map((variant) => variant.id)

      expect([style.id, ids.slice(-5)]).toEqual([
        style.id,
        [
          'label-left',
          'label-right',
          'label-inside',
          'badge-shape-square',
          'badge-shape-diamond',
        ],
      ])
    }
  })

  /** 验证名位变体仅修补外置显示名图元。 */
  it('三条名位变体只补外置显示名那一枚', () => {
    for (const variant of TWIN_2D_LABEL_VARIANTS) {
      expect([variant.id, Object.keys(variant.patch)]).toEqual([
        variant.id,
        [TWIN_2D_LABEL_OUTER_PRIM_ID],
      ])
      expect([variant.id, variant.rootPatch]).toEqual([variant.id, {}])
    }
  })

  /** 验证每次构造外挂件返回独立对象实例。 */
  it('外挂件是逐份新建的对象，不是十一份共享的同一个引用', () => {
    const [first, second] = [twin2dChromePrims(), twin2dChromePrims()]

    expect(first[0]).not.toBe(second[0])
    expect(first[0]).toEqual(second[0])
  })
})

/** 验证外挂图元可见性由条件表达式控制。 */
describe('哪一枚显示由 when 条件决定', () => {
  /** 验证不同显示名位置下对应显示名图元的可见状态。 */
  it('bottom 走自然名位、另四档走外置那一枚、hidden 两枚都不画', () => {
    for (const style of ALL_STYLES) {
      for (const pos of POSITIONS) {
        const expected =
          pos === 'hidden'
            ? []
            : [pos === 'bottom' ? 'label-natural' : TWIN_2D_LABEL_OUTER_PRIM_ID]

        expect([style.id, pos, shownLabels(style, pos)]).toEqual([
          style.id,
          pos,
          expected,
        ])
      }
    }
  })

  /** 验证角标图元仅在角标文本非空时可见。 */
  it('角标按 node.badge 有没有值决定画不画，空串不画', () => {
    const badge = badgePrim()
    if (badge.when === null) throw new Error('角标没有显示条件')

    expect(evalCondition(badge.when, fieldCtx('badge', 'A1'))).toBe(true)
    expect(evalCondition(badge.when, fieldCtx('badge', ''))).toBe(false)
  })
})

/** 验证外挂件与宿主样式满足归一化恒等。 */
describe('外挂件本身就是归一化后的数据', () => {
  /** 验证外挂图元经归一化后保持不变。 */
  it('两枚图元过一遍归一化逐字不变', () => {
    for (const prim of twin2dChromePrims()) {
      expect(normalizePrim(structuredClone(prim), 0)).toEqual(prim)
    }
  })

  /** 验证名位变体补丁经归一化后保持不变。 */
  it('三条名位补丁过一遍归一化逐字不变', () => {
    for (const variant of TWIN_2D_LABEL_VARIANTS) {
      const patch = variant.patch[TWIN_2D_LABEL_OUTER_PRIM_ID]

      expect([variant.id, normalizePrimPatch(structuredClone(patch))]).toEqual([
        variant.id,
        patch,
      ])
    }
  })

  /** 验证全部预置样式经归一化后保持不变。 */
  it('十一份样式整份过一遍归一化逐字不变', () => {
    for (const style of ALL_STYLES) {
      expect(normalizeNodeStyle(structuredClone(style))).toEqual(style)
    }
  })
})

/** 验证外挂件装配函数仅执行追加操作。 */
describe('twin2dWithChrome 只做追加', () => {
  /** 验证装配后保留原有图元与尺寸并追加外挂件与变体。 */
  it('样式自己的图元与变体一个不动，两枚外挂件与三条变体接在后面', () => {
    const bare: Twin2dNodeStyle = {
      id: 'x',
      name: 'X',
      category: 'misc',
      accent: '',
      defaultStatus: 'online',
      size: { w: 100, h: 60 },
      prims: [labelOuterPrim()],
      ports: [],
      slots: [],
      outline: { kind: 'rect', r: 0 },
      variants: [],
    }
    const dressed = twin2dWithChrome(bare)

    expect(dressed.prims.map((prim) => prim.id)).toEqual([
      TWIN_2D_LABEL_OUTER_PRIM_ID,
      TWIN_2D_BADGE_PRIM_ID,
      TWIN_2D_LABEL_OUTER_PRIM_ID,
    ])
    expect(dressed.variants).toHaveLength(
      TWIN_2D_LABEL_VARIANTS.length + TWIN_2D_BADGE_SHAPE_VARIANTS.length,
    )
    expect(dressed.size).toEqual(bare.size)
  })
})
