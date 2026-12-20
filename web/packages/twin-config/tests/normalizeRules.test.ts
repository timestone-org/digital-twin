/** @fileoverview 距离规则、可见性规则与点击距离门禁的归一化测试。 */
import { describe, expect, it } from 'vitest'

import {
  ALWAYS_VISIBLE,
  NO_CLICK_LIMIT,
  normalizeClickDistance,
  normalizeDistance,
  normalizeVisibility,
} from '../src/normalizeRules'

/** 验证距离阈值的解析与参考系回落规则。 */
describe('距离规则', () => {
  /** 验证缺失或非法距离阈值返回空值。 */
  it('阈值取不到就是没配，不回落成 0', () => {
    expect(normalizeDistance({}, 'orbit')).toBeNull()
    expect(normalizeDistance({ value: 'far' }, 'orbit')).toBeNull()
    expect(normalizeDistance(null, 'orbit')).toBeNull()
  })

  /** 验证零阈值被保留为合法配置。 */
  it('零是一个合法阈值，与没配不是一回事', () => {
    expect(normalizeDistance({ value: 0 }, 'orbit')).toEqual({
      ref: 'orbit',
      value: 0,
    })
  })

  /** 验证负阈值被原样保留。 */
  it('负阈值照收：语义由消费方定，归一化不替它判断', () => {
    expect(normalizeDistance({ value: -3 }, 'self')?.value).toBe(-3)
  })

  /** 验证缺失或未知参考系回落到传入默认值。 */
  it('参考系缺省按这一处给的来，不认识的取值也回落到它', () => {
    expect(normalizeDistance({ value: 1 }, 'part-center')?.ref).toBe(
      'part-center',
    )
    expect(normalizeDistance({ value: 1, ref: 'camera' }, 'self')?.ref).toBe(
      'self',
    )
  })

  /** 验证显式参考系覆盖默认值。 */
  it('显式给的参考系压过缺省', () => {
    expect(normalizeDistance({ value: 1, ref: 'orbit' }, 'self')?.ref).toBe(
      'orbit',
    )
  })
})

/** 验证可见性规则的默认值、距离隐藏与淡出配置。 */
describe('可见性规则', () => {
  /** 验证空输入返回始终可见规则。 */
  it('什么都没配时看得见，且不随距离变', () => {
    expect(normalizeVisibility(undefined)).toEqual(ALWAYS_VISIBLE)
  })

  /** 验证空对象输入默认可见。 */
  it('缺省是看得见', () => {
    expect(normalizeVisibility({}).visible).toBe(true)
  })

  /** 验证旧版可见性布尔回退参数仍生效。 */
  it('老写法 visible 仍然读得进来', () => {
    expect(normalizeVisibility(undefined, false).visible).toBe(false)
    expect(normalizeVisibility(undefined, true).visible).toBe(true)
  })

  /** 验证规则内显式可见性覆盖回退参数。 */
  it('规则里的 visible 压过老写法', () => {
    expect(normalizeVisibility({ visible: true }, false).visible).toBe(true)
  })

  /** 验证近距与远距隐藏阈值相互独立。 */
  it('两条距离隐藏各自独立，没配的那条留 null', () => {
    const rule = normalizeVisibility({ hideAbove: { value: 50 } })
    expect(rule.hideBelow).toBeNull()
    expect(rule.hideAbove).toEqual({ ref: 'orbit', value: 50 })
  })

  /** 验证缺少阈值的淡出规则被置空。 */
  it('淡出缺了阈值整条作废——半条规则插不出透明度', () => {
    expect(
      normalizeVisibility({ fade: { direction: 'below' } }).fade,
    ).toBeNull()
  })

  /** 验证淡出透明度夹取区间及默认方向。 */
  it('淡出的透明度夹在 [0,1]，方向缺省是远处淡', () => {
    const fade = normalizeVisibility({
      fade: { at: { value: 10 }, opacity: 9 },
    }).fade
    expect(fade).toEqual({
      at: { ref: 'orbit', value: 10 },
      direction: 'above',
      opacity: 1,
    })
  })

  /** 验证淡出透明度缺省值为零。 */
  it('淡出的透明度缺省是全透明：配了淡出却不给值时该淡掉', () => {
    expect(
      normalizeVisibility({ fade: { at: { value: 10 } } }).fade?.opacity,
    ).toBe(0)
  })
})

/** 验证部件点击距离门禁的默认值与参考系规则。 */
describe('点击门禁', () => {
  /** 验证空输入返回无限制点击规则。 */
  it('什么都没配时任何距离都能点', () => {
    expect(normalizeClickDistance(undefined)).toEqual(NO_CLICK_LIMIT)
  })

  /** 验证点击门禁三个阈值默认使用部件中心参考系。 */
  it('三个阈值的缺省参考系都是部件包围盒中心', () => {
    const rule = normalizeClickDistance({
      min: { value: 1 },
      max: { value: 2 },
      farThreshold: { value: 3 },
    })
    expect([rule.min?.ref, rule.max?.ref, rule.farThreshold?.ref]).toEqual([
      'part-center',
      'part-center',
      'part-center',
    ])
  })

  /** 验证仅配置部分门禁阈值时其余保持为空。 */
  it('只配一条时另外两条留 null，不凭空补一个上限', () => {
    const rule = normalizeClickDistance({ max: { value: 30 } })
    expect(rule.min).toBeNull()
    expect(rule.farThreshold).toBeNull()
    expect(rule.max?.value).toBe(30)
  })
})
