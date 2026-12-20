/** @fileoverview 按相机距离判定元素显隐、淡出与点击门禁的规则契约。 */
import type {
  TwinClickDistanceRule,
  TwinDistanceRef,
  TwinVisibilityRule,
} from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { resolveClickGate, resolveVisibility } from '../src/distanceRules'

/**
 * 构造三种参考系各不相同的距离查询函数。
 * @param over 需要覆盖的参考系距离值
 */
function distances(over: Partial<Record<TwinDistanceRef, number | null>> = {}) {
  const table: Record<TwinDistanceRef, number | null> = {
    orbit: 10,
    self: 20,
    'part-center': 30,
    ...over,
  }
  return (ref: TwinDistanceRef): number | null => table[ref]
}

/**
 * 构造测试用显隐规则对象。
 * @param over 需要覆盖的规则字段
 */
function rule(over: Partial<TwinVisibilityRule> = {}): TwinVisibilityRule {
  return {
    visible: true,
    hideBelow: null,
    hideAbove: null,
    fade: null,
    ...over,
  }
}

/**
 * 构造测试用点击距离规则对象。
 * @param over 需要覆盖的规则字段
 */
function clickRule(
  over: Partial<TwinClickDistanceRule> = {},
): TwinClickDistanceRule {
  return { min: null, max: null, farThreshold: null, ...over }
}

/** 验证距离显隐判定的阈值、参考系与缺省兜底语义。 */
describe('显隐', () => {
  /** 验证显式隐藏的元素不受距离影响始终不可见。 */
  it('作者直接关掉的，距离再合适也不显示', () => {
    expect(
      resolveVisibility(rule({ visible: false }), distances()).visible,
    ).toBe(false)
  })

  /** 验证未配置任何规则时元素完全显示。 */
  it('一条规则都没配时完全显示', () => {
    expect(resolveVisibility(rule(), distances())).toEqual({
      visible: true,
      opacity: 1,
    })
  })

  /** 验证距离小于下限阈值时元素隐藏。 */
  it('近于阈值时隐藏', () => {
    const near = rule({ hideBelow: { ref: 'orbit', value: 15 } })

    expect(resolveVisibility(near, distances()).visible).toBe(false)
  })

  /** 验证距离大于上限阈值时元素隐藏。 */
  it('远于阈值时隐藏', () => {
    const far = rule({ hideAbove: { ref: 'orbit', value: 5 } })

    expect(resolveVisibility(far, distances()).visible).toBe(false)
  })

  /** 验证距离恰好等于上下限阈值时保持可见。 */
  it('刚好等于阈值时不隐藏，两边都是严格比较', () => {
    const below = rule({ hideBelow: { ref: 'orbit', value: 10 } })
    const above = rule({ hideAbove: { ref: 'orbit', value: 10 } })

    expect(resolveVisibility(below, distances()).visible).toBe(true)
    expect(resolveVisibility(above, distances()).visible).toBe(true)
  })

  /** 验证显隐判定使用规则自身指定的距离参考系。 */
  it('按规则自带的参考系取距离，不是随便挑一个', () => {
    const bySelf = rule({ hideAbove: { ref: 'self', value: 15 } })
    const byOrbit = rule({ hideAbove: { ref: 'orbit', value: 15 } })

    expect(resolveVisibility(bySelf, distances()).visible).toBe(false)
    expect(resolveVisibility(byOrbit, distances()).visible).toBe(true)
  })

  /** 验证上下限阈值可各自指定不同的参考系。 */
  it('两条阈值可以各用各的参考系', () => {
    const mixed = rule({
      hideBelow: { ref: 'orbit', value: 5 },
      hideAbove: { ref: 'part-center', value: 25 },
    })

    expect(resolveVisibility(mixed, distances()).visible).toBe(false)
  })

  /** 验证距离不可用时不隐藏元素。 */
  it('距离取不到时不隐藏', () => {
    const near = rule({ hideBelow: { ref: 'orbit', value: 999 } })

    expect(resolveVisibility(near, distances({ orbit: null })).visible).toBe(
      true,
    )
  })

  /** 验证距离为 NaN 时不隐藏元素。 */
  it('距离是 NaN 时同样不隐藏', () => {
    const near = rule({ hideBelow: { ref: 'orbit', value: 999 } })

    expect(
      resolveVisibility(near, distances({ orbit: Number.NaN })).visible,
    ).toBe(true)
  })

  /** 验证下限阈值为 0 时按有效阈值判定而非视作未配置。 */
  it('hideBelow 配成 0 永不成立，而不是当成没配', () => {
    const zero = rule({ hideBelow: { ref: 'orbit', value: 0 } })

    expect(resolveVisibility(zero, distances()).visible).toBe(true)
  })
})

/** 验证距离淡出规则的不透明度计算与边界夹取。 */
describe('淡出', () => {
  /** 验证近处淡出在距离低于阈值时应用目标不透明度。 */
  it('近处淡出：近于阈值时用配的不透明度', () => {
    const faded = rule({
      fade: {
        at: { ref: 'orbit', value: 15 },
        direction: 'below',
        opacity: 0.2,
      },
    })

    expect(resolveVisibility(faded, distances())).toEqual({
      visible: true,
      opacity: 0.2,
    })
  })

  /** 验证远处淡出在距离高于阈值时应用目标不透明度。 */
  it('远处淡出：远于阈值时用配的不透明度', () => {
    const faded = rule({
      fade: {
        at: { ref: 'orbit', value: 5 },
        direction: 'above',
        opacity: 0.3,
      },
    })

    expect(resolveVisibility(faded, distances()).opacity).toBe(0.3)
  })

  /** 验证未进入淡出区间时保持完全不透明。 */
  it('不在淡出那一侧时完全不透明', () => {
    const faded = rule({
      fade: {
        at: { ref: 'orbit', value: 5 },
        direction: 'below',
        opacity: 0.2,
      },
    })

    expect(resolveVisibility(faded, distances()).opacity).toBe(1)
  })

  /** 验证元素已被隐藏时直接保持不可见状态。 */
  it('已经被隐藏的元素不再谈淡出', () => {
    const both = rule({
      hideAbove: { ref: 'orbit', value: 5 },
      fade: {
        at: { ref: 'orbit', value: 5 },
        direction: 'above',
        opacity: 0.3,
      },
    })

    expect(resolveVisibility(both, distances()).visible).toBe(false)
  })

  /** 验证淡出参考距离缺失时保持完全不透明。 */
  it('淡出阈值的距离取不到时按不淡出', () => {
    const faded = rule({
      fade: { at: { ref: 'self', value: 999 }, direction: 'below', opacity: 0 },
    })

    expect(resolveVisibility(faded, distances({ self: null })).opacity).toBe(1)
  })

  /** 验证非法 NaN 不透明度回退为完全不透明。 */
  it('不透明度是 NaN 时退回不透明', () => {
    const faded = rule({
      fade: {
        at: { ref: 'orbit', value: 15 },
        direction: 'below',
        opacity: Number.NaN,
      },
    })

    expect(resolveVisibility(faded, distances()).opacity).toBe(1)
  })

  /** 验证越界不透明度会被夹取到 0 至 1 之间。 */
  it('不透明度超出 0..1 时夹回来', () => {
    const over = rule({
      fade: { at: { ref: 'orbit', value: 15 }, direction: 'below', opacity: 5 },
    })
    const under = rule({
      fade: {
        at: { ref: 'orbit', value: 15 },
        direction: 'below',
        opacity: -2,
      },
    })

    expect(resolveVisibility(over, distances()).opacity).toBe(1)
    expect(resolveVisibility(under, distances()).opacity).toBe(0)
  })
})

/** 验证按相机距离执行的点击门禁判定语义。 */
describe('点击门禁', () => {
  /** 验证未配置门禁规则时默认放行点击。 */
  it('什么都没配时放行', () => {
    expect(resolveClickGate(clickRule(), distances())).toBe('allow')
  })

  /** 验证距离小于最小点击距离时阻止点击。 */
  it('近于 min 时挡掉', () => {
    const gate = clickRule({ min: { ref: 'orbit', value: 15 } })

    expect(resolveClickGate(gate, distances())).toBe('block')
  })

  /** 验证距离大于最大点击距离时阻止点击。 */
  it('远于 max 时挡掉', () => {
    const gate = clickRule({ max: { ref: 'orbit', value: 5 } })

    expect(resolveClickGate(gate, distances())).toBe('block')
  })

  /** 验证距离超过远近分界线时先执行拉近操作。 */
  it('远于分界时先拉近，不算真点击', () => {
    const gate = clickRule({ farThreshold: { ref: 'orbit', value: 5 } })

    expect(resolveClickGate(gate, distances())).toBe('approach')
  })

  /** 验证距离位于远近分界线内时直接放行点击。 */
  it('近于分界时是真点击', () => {
    const gate = clickRule({ farThreshold: { ref: 'orbit', value: 50 } })

    expect(resolveClickGate(gate, distances())).toBe('allow')
  })

  /** 验证同时超出上限与分界阈值时优先阻止点击。 */
  it('既超出 max 又超出分界时是挡掉，不是拉近', () => {
    const gate = clickRule({
      max: { ref: 'orbit', value: 5 },
      farThreshold: { ref: 'orbit', value: 5 },
    })

    expect(resolveClickGate(gate, distances())).toBe('block')
  })

  /** 验证非正数阈值视为不限制。 */
  it('阈值 ≤ 0 一律不限制', () => {
    const zero = clickRule({
      min: { ref: 'orbit', value: 0 },
      max: { ref: 'orbit', value: -1 },
    })

    expect(resolveClickGate(zero, distances())).toBe('allow')
  })

  /** 验证距离不可用时默认放行点击。 */
  it('距离取不到时一律放行', () => {
    const gate = clickRule({ max: { ref: 'part-center', value: 1 } })

    expect(resolveClickGate(gate, distances({ 'part-center': null }))).toBe(
      'allow',
    )
  })

  /** 验证距离为 NaN 时默认放行点击。 */
  it('距离是 NaN 时同样放行', () => {
    const gate = clickRule({ max: { ref: 'part-center', value: 1 } })

    expect(
      resolveClickGate(gate, distances({ 'part-center': Number.NaN })),
    ).toBe('allow')
  })
})
