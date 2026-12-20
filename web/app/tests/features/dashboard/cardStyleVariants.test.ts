/** @fileoverview 校验卡片外观预设风格的键登记、元信息完整性、默认重置补丁与回填匹配逻辑。 */
import { isChromeKey } from '@dt/contracts'
import { mergeCardChrome, cardVars } from '@dt/runtime'
import { describe, expect, it } from 'vitest'

import {
  CARD_STYLE_KEYS,
  CARD_STYLE_VARIANTS,
  CUSTOM_STYLE_ID,
  MINIMAL_OUTLINE_STYLE,
  GLASS_STYLE,
  matchCardStyle,
  resetStylePatch,
} from '@/features/dashboard/cardStyleVariants'

/** 风格预设取值规范测试。 */
describe('风格取值', () => {
  /** 验证所有预设涉及的键均已登记在外观键清单中。 */
  it('涉及的键全部登记在外观键清单里', () => {
    const stray = CARD_STYLE_KEYS.filter((key) => !isChromeKey(key))

    expect(stray, `风格写了清单外的键：${stray.join(', ')}`).toEqual([])
  })

  /** 验证每个风格预设包含有效标识、提示文案与补丁对象。 */
  it('每个风格都有 id、文案与一份取值', () => {
    for (const variant of CARD_STYLE_VARIANTS) {
      expect(variant.id, variant.label).not.toBe('')
      expect(variant.hint.length, variant.label).toBeGreaterThan(0)
      expect(typeof variant.patch(), variant.label).toBe('object')
    }
  })

  /** 验证预设标识唯一且不与自定义状态标识冲突。 */
  it('id 不重复，且不占用「自定义」这个回填专用值', () => {
    const ids = CARD_STYLE_VARIANTS.map((variant) => variant.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain(CUSTOM_STYLE_ID)
  })

  /** 验证预设取值对象处于冻结状态。 */
  it('取值表冻结，改一处不会污染下一次写入', () => {
    expect(Object.isFrozen(MINIMAL_OUTLINE_STYLE)).toBe(true)
  })
})

/** 平台默认重置补丁测试。 */
describe('平台默认 = 删键', () => {
  /** 验证重置补丁将风格涉及的全部键置为 undefined。 */
  it('把风格写过的键逐个置空，交给字段组删键', () => {
    const patch = resetStylePatch()

    expect(Object.keys(patch).sort()).toEqual([...CARD_STYLE_KEYS].sort())
    expect(Object.values(patch).every((value) => value === undefined)).toBe(
      true,
    )
  })
})

/** 风格回填匹配测试。 */
describe('回填判定', () => {
  /** 验证相关键未设置或为空时匹配为平台默认风格。 */
  it('这批键一个都没设就是平台默认', () => {
    expect(matchCardStyle({})).toBe('default')
    expect(matchCardStyle({ radius: undefined, bg: '' })).toBe('default')
  })

  /** 验证全部风格键逐项等值时匹配到对应预设风格。 */
  it('逐键等值才认这个风格，数组按元素比', () => {
    expect(matchCardStyle({ ...MINIMAL_OUTLINE_STYLE })).toBe('minimal')
    expect(
      matchCardStyle({ ...MINIMAL_OUTLINE_STYLE, titlePadding: [10, 12, 8] }),
    ).toBe('minimal')
  })

  /** 验证玻璃风格与极简描边风格切换时正确覆盖冲突装饰键并回填匹配。 */
  it('玻璃外观与极简描边互换时清除另一套的装饰参数', () => {
    const glass = CARD_STYLE_VARIANTS.find((variant) => variant.id === 'glass')
    const minimal = CARD_STYLE_VARIANTS.find(
      (variant) => variant.id === 'minimal',
    )
    const toGlass = { ...MINIMAL_OUTLINE_STYLE, ...glass?.patch() }
    expect(toGlass.titleRule).toBe('none')
    const effective = mergeCardChrome(MINIMAL_OUTLINE_STYLE, GLASS_STYLE)
    expect(cardVars(effective)['--card-title-rule-display']).not.toBe('block')
    expect(matchCardStyle(toGlass)).toBe('glass')
    expect(matchCardStyle({ ...GLASS_STYLE, titleRule: 'hatch' })).toBe(
      CUSTOM_STYLE_ID,
    )
    expect(matchCardStyle({ ...toGlass, ...minimal?.patch() })).toBe('minimal')
  })

  /** 验证任一风格键偏离预设时判定为自定义风格。 */
  it('动过一项就是自定义，不谎报成某个风格', () => {
    expect(matchCardStyle({ ...MINIMAL_OUTLINE_STYLE, radius: 12 })).toBe(
      CUSTOM_STYLE_ID,
    )
    expect(
      matchCardStyle({ ...MINIMAL_OUTLINE_STYLE, titlePadding: [10, 12] }),
    ).toBe(CUSTOM_STYLE_ID)
    expect(matchCardStyle({ radius: 4 })).toBe(CUSTOM_STYLE_ID)
  })

  /** 验证非风格范围的外观键不影响风格匹配结果。 */
  it('风格外的键不参与判定', () => {
    expect(matchCardStyle({ hoverLift: 6 })).toBe('default')
  })
})
