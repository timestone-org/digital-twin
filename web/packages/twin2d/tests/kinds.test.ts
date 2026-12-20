/**
 * @fileoverview 测试 2D 孪生闭合取值域常量、派生集合与内置图标集合的一致性。
 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_ANCHORS,
  TWIN_2D_ANIM_KINDS,
  TWIN_2D_CONDITION_KINDS,
  TWIN_2D_FIELD_TESTS,
  TWIN_2D_NODE_FIELDS,
  TWIN_2D_VALUE_FORMATS,
  TWIN_2D_DEFAULT_STATUSES,
  TWIN_2D_EDGE_ROUTES,
  TWIN_2D_EXPR_KINDS,
  TWIN_2D_FILL_KINDS,
  TWIN_2D_FIXED_COLOR_SPRITES,
  TWIN_2D_MARK_KINDS,
  TWIN_2D_PLACEMENT_KINDS,
  TWIN_2D_PORT_SIDES,
  TWIN_2D_PRIM_KINDS,
  TWIN_2D_ROUTE_KINDS,
  TWIN_2D_SHAPE_KINDS,
  TWIN_2D_SIDES,
  TWIN_2D_SIDE_PRIORITY,
  TWIN_2D_SPRITE_GRADIENT_IDS,
  TWIN_2D_SPRITE_IDS,
  TWIN_2D_STATUSES,
  TWIN_2D_THRESHOLD_OPS,
  TWIN_2D_TRANSITION_PROPS,
} from '../src/kinds'

// 待校验闭合取值域白名单列表
const CLOSED_SETS: readonly (readonly [string, readonly string[]])[] = [
  ['图元', TWIN_2D_PRIM_KINDS],
  ['摆位', TWIN_2D_PLACEMENT_KINDS],
  ['锚点', TWIN_2D_ANCHORS],
  ['状态', TWIN_2D_STATUSES],
  ['缺省状态', TWIN_2D_DEFAULT_STATUSES],
  ['标注', TWIN_2D_MARK_KINDS],
  ['走线', TWIN_2D_ROUTE_KINDS],
  ['连线走线', TWIN_2D_EDGE_ROUTES],
  ['出线方向', TWIN_2D_PORT_SIDES],
  ['过渡属性', TWIN_2D_TRANSITION_PROPS],
  ['动画', TWIN_2D_ANIM_KINDS],
  ['填充', TWIN_2D_FILL_KINDS],
  ['几何', TWIN_2D_SHAPE_KINDS],
  ['条件', TWIN_2D_CONDITION_KINDS],
  ['节点字段', TWIN_2D_NODE_FIELDS],
  ['字段判据', TWIN_2D_FIELD_TESTS],
  ['格式档', TWIN_2D_VALUE_FORMATS],
  ['算式算子', TWIN_2D_EXPR_KINDS],
  ['阈值算子', TWIN_2D_THRESHOLD_OPS],
  ['内置图标', TWIN_2D_SPRITE_IDS],
  ['多色图标', TWIN_2D_FIXED_COLOR_SPRITES],
  ['文档级渐变', TWIN_2D_SPRITE_GRADIENT_IDS],
]

/** 验证各类闭合取值域白名单的唯一性与完整性。 */
describe('闭合取值域', () => {
  /** 验证各白名单不包含重复项。 */
  it('每一份白名单里都没有重名档', () => {
    for (const [name, values] of CLOSED_SETS) {
      expect([name, new Set(values).size]).toEqual([name, values.length])
    }
  })

  /** 验证各取值域枚举数量与顺序符合契约。 */
  it('档数与设计文档逐条对得上', () => {
    expect(TWIN_2D_PRIM_KINDS).toEqual(['box', 'vec', 'ico', 'txt'])
    expect(TWIN_2D_PLACEMENT_KINDS).toHaveLength(5)
    expect(TWIN_2D_ANCHORS).toHaveLength(9)
    expect(TWIN_2D_MARK_KINDS).toEqual(['rect', 'line', 'text'])
    expect(TWIN_2D_TRANSITION_PROPS).toHaveLength(6)
    expect(TWIN_2D_ANIM_KINDS).toHaveLength(5)
    expect(TWIN_2D_EXPR_KINDS).toHaveLength(7)
    expect(TWIN_2D_CONDITION_KINDS).toHaveLength(7)
    expect(TWIN_2D_NODE_FIELDS).toEqual(['labelPos', 'badge', 'badgeShape'])
    expect(TWIN_2D_FIELD_TESTS).toEqual(['in', 'present'])
    expect(TWIN_2D_VALUE_FORMATS).toEqual([
      'auto',
      'kwhShort',
      'grouped',
      'trim2',
    ])
  })

  /** 验证阈值算子清单与共享定义一致。 */
  it('阈值算子逐字是那八档', () => {
    expect(TWIN_2D_THRESHOLD_OPS).toEqual([
      'lt',
      'lte',
      'gt',
      'gte',
      'between',
      'outside',
      'eq',
      'neq',
    ])
  })
})

/** 验证派生集合由基础取值域正确组合而成。 */
describe('派生出来的几组', () => {
  /** 验证缺省状态包含全部基础状态及 hidden。 */
  it('缺省状态 = 四档状态再加一个 hidden', () => {
    expect(TWIN_2D_DEFAULT_STATUSES).toEqual([...TWIN_2D_STATUSES, 'hidden'])
  })

  /** 验证连线走线集合由 auto 和基础走线组成。 */
  it('连线走线 = auto 加四档走线', () => {
    expect(TWIN_2D_EDGE_ROUTES).toEqual(['auto', ...TWIN_2D_ROUTE_KINDS])
  })

  /** 验证端口出线方向包含四边方向与 auto。 */
  it('端口出线方向 = 四档 Side 再加一个待解析的 auto', () => {
    expect(TWIN_2D_PORT_SIDES).toEqual([...TWIN_2D_SIDES, 'auto'])
    expect(TWIN_2D_SIDES).not.toContain('auto')
  })

  /** 验证并列方向解析优先级顺序。 */
  it('并列时的解析序就是 Side 的文档序', () => {
    expect(TWIN_2D_SIDE_PRIORITY).toEqual(['top', 'right', 'bottom', 'left'])
  })
})

/** 验证内置图标符号集、多色子集与渐变标识的一致性。 */
describe('内置图标集', () => {
  /** 验证内置图标 symbol id 清单完整匹配。 */
  it('11 枚 symbol id 逐个对得上 icons.svg', () => {
    expect(TWIN_2D_SPRITE_IDS).toEqual([
      'ico-src-waste-heat',
      'ico-src-steam',
      'ico-src-air-source',
      'ico-src-solar',
      'ico-vsl-tank',
      'ico-vsl-manifold',
      'ico-hx',
      'ico-term-shower',
      'ico-term-radiator',
      'ico-term-ac',
      'ico-tap',
    ])
  })

  /** 验证多色图标列表是内置图标集的能源源子集。 */
  it('4 枚多色图标是 11 枚的子集，且正好是四枚能源源图标', () => {
    expect(TWIN_2D_FIXED_COLOR_SPRITES).toHaveLength(4)
    for (const id of TWIN_2D_FIXED_COLOR_SPRITES) {
      expect(TWIN_2D_SPRITE_IDS).toContain(id)
      expect(id.startsWith('ico-src-')).toBe(true)
    }
  })

  /** 验证文档级渐变 id 不与图标 symbol id 冲突。 */
  it('四个文档级渐变 id 与 symbol id 不重名', () => {
    for (const id of TWIN_2D_SPRITE_GRADIENT_IDS) {
      expect(TWIN_2D_SPRITE_IDS).not.toContain(id)
    }
  })
})
