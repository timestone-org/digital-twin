/** @fileoverview 信息牌图形字段的量程、占比与阈值档色语义测试。 */
import { describe, expect, it } from 'vitest'

import {
  panelFieldRatio,
  panelFieldSpan,
  panelFieldTone,
  panelKindUsesRange,
  panelKindUsesSeries,
} from '../src/panelGraph'
import type { TwinPanelField, TwinPanelLevel } from '../src/types'

/**
 * 构造测试用信息牌字段配置。
 *
 * @param overrides 需要覆盖的字段属性。
 */
function field(overrides: Partial<TwinPanelField> = {}): TwinPanelField {
  return {
    key: 'f1',
    label: '温度',
    unit: '℃',
    prefix: '',
    decimals: null,
    staticText: '',
    kind: 'bar',
    min: 0,
    max: 100,
    levels: [],
    ...overrides,
  }
}

/**
 * 构造测试用阈值档位配置。
 *
 * @param at 档位触发阈值。
 * @param tone 档位对应色调。
 */
function level(at: number, tone: TwinPanelLevel['tone']): TwinPanelLevel {
  return { id: `l-${at}`, at, tone }
}

/** 画法量程与序列需求测试。 */
describe('画法要什么', () => {
  /** 验证各画法是否正确声明量程需求。 */
  it('进度条、仪表、趋势线与柱群吃量程，其余不吃', () => {
    expect(panelKindUsesRange('bar')).toBe(true)
    expect(panelKindUsesRange('gauge')).toBe(true)
    expect(panelKindUsesRange('sparkline')).toBe(true)
    expect(panelKindUsesRange('bars')).toBe(true)
    expect(panelKindUsesRange('text')).toBe(false)
    expect(panelKindUsesRange('hero')).toBe(false)
    expect(panelKindUsesRange('dot')).toBe(false)
    expect(panelKindUsesRange('delta')).toBe(false)
  })

  /** 验证仅序列型画法请求历史序列数据。 */
  it('只有趋势线与柱群攒历史序列', () => {
    expect(panelKindUsesSeries('sparkline')).toBe(true)
    expect(panelKindUsesSeries('bars')).toBe(true)
    expect(panelKindUsesSeries('bar')).toBe(false)
    expect(panelKindUsesSeries('gauge')).toBe(false)
  })
})

/** 量程跨度与占比计算测试。 */
describe('量程', () => {
  /** 验证量程跨度按上下限差值计算。 */
  it('跨度是上限减下限', () => {
    expect(panelFieldSpan(field({ min: 20, max: 80 }))).toBe(60)
  })

  /** 验证无效量程不返回跨度。 */
  it('上限不大于下限时没有跨度', () => {
    expect(panelFieldSpan(field({ min: 50, max: 50 }))).toBeNull()
    expect(panelFieldSpan(field({ min: 80, max: 20 }))).toBeNull()
  })

  /** 验证读数按量程归一化为比例值。 */
  it('读数按量程归一到 0–1', () => {
    expect(panelFieldRatio(field({ min: 0, max: 200 }), 50)).toBe(0.25)
    expect(panelFieldRatio(field({ min: 20, max: 40 }), 30)).toBe(0.5)
  })

  /** 验证超量程读数夹取到端点。 */
  it('超量程夹到两端，不越界', () => {
    expect(panelFieldRatio(field(), 500)).toBe(1)
    expect(panelFieldRatio(field(), -500)).toBe(0)
  })

  /** 验证无效量程或读数返回空占比。 */
  it('量程画不出来或读数取不到时给 null', () => {
    expect(panelFieldRatio(field({ min: 9, max: 9 }), 9)).toBeNull()
    expect(panelFieldRatio(field(), Number.NaN)).toBeNull()
    expect(panelFieldRatio(field(), undefined)).toBeNull()
    expect(panelFieldRatio(field(), '不是数')).toBeNull()
  })

  /** 验证字符串数值可参与占比计算。 */
  it('字符串数值照样算得出占比', () => {
    expect(panelFieldRatio(field(), '25')).toBe(0.25)
  })
})

/** 阈值档色调匹配测试。 */
describe('阈值档', () => {
  /** 验证未配置阈值时不返回色调。 */
  it('没配阈值时不换色', () => {
    expect(panelFieldTone(field(), 99)).toBeNull()
  })

  /** 验证未达到任何阈值时不返回色调。 */
  it('没到任何一档时不换色', () => {
    expect(
      panelFieldTone(field({ levels: [level(80, 'danger')] }), 20),
    ).toBeNull()
  })

  /** 验证达到阈值时返回对应档位色调。 */
  it('到了就换成那一档的色', () => {
    const built = field({ levels: [level(60, 'warning'), level(80, 'danger')] })
    expect(panelFieldTone(built, 70)).toBe('warning')
    expect(panelFieldTone(built, 90)).toBe('danger')
  })

  /** 验证阈值边界采用大于等于判定。 */
  it('阈值取的是「大于等于」，正好等于也算命中', () => {
    expect(panelFieldTone(field({ levels: [level(60, 'warning')] }), 60)).toBe(
      'warning',
    )
  })

  /** 验证档位顺序不影响高优先级阈值命中。 */
  it('危险档写在预警档前面时，超危险线的读数仍是危险色', () => {
    const built = field({ levels: [level(80, 'danger'), level(60, 'warning')] })

    expect(panelFieldTone(built, 90)).toBe('danger')
    expect(panelFieldTone(built, 70)).toBe('warning')
  })

  /** 验证无效读数不命中任何阈值色调。 */
  it('读数取不到时不换色', () => {
    const built = field({ levels: [level(0, 'danger')] })
    expect(panelFieldTone(built, Number.NaN)).toBeNull()
    expect(panelFieldTone(built, undefined)).toBeNull()
  })
})
