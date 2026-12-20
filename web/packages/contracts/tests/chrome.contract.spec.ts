/** @fileoverview 卡片外观键清单、键名判定函数与读数字体目录的契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  CHROME_KEYS,
  DASHBOARD_DIGIT_FONT_OPTIONS,
  dashboardDigitFontFamily,
  isChromeKey,
} from '../src/index'
import type {
  CardChrome,
  ChromeKey,
  ChromeKeySpec,
  ChromeKeyType,
} from '../src/index'

// 外观键规格清单
const SPECS: readonly ChromeKeySpec[] = CHROME_KEYS

// 外观键取值类型成员全集
const CHROME_KEY_TYPE_MEMBERS: Record<ChromeKeyType, true> = {
  color: true,
  number: true,
  boolean: true,
  enum: true,
  number3: true,
}

/** 校验卡片外观键清单的完整性与约束。 */
describe('外观键清单', () => {
  /** 校验外观键名不存在重复。 */
  it('键名唯一', () => {
    const keys = SPECS.map((spec) => spec.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 校验所有取值类型均被覆盖且与类型成员一致。 */
  it('取值类型只有这五档，且都被用上', () => {
    const used = new Set(SPECS.map((spec) => spec.type))
    expect([...used].sort()).toEqual(
      Object.keys(CHROME_KEY_TYPE_MEMBERS).sort(),
    )
  })

  /** 校验仅枚举键携带非空合法值表。 */
  it('枚举键都带非空的合法值表，非枚举键都不带', () => {
    for (const spec of SPECS) {
      expect(Array.isArray(spec.values), spec.key).toBe(spec.type === 'enum')
    }
    for (const spec of SPECS) {
      if (spec.type === 'enum') {
        expect(spec.values?.length, spec.key).toBeGreaterThan(0)
      }
    }
  })

  /** 校验合法值表不包含空字符串。 */
  it('合法值表里不含空串，未设置是删键而不是一个值', () => {
    for (const spec of SPECS) {
      expect(spec.values ?? [], spec.key).not.toContain('')
    }
  })

  /** 校验缺省枚举值不出现在合法值表中。 */
  it('缺省档的枚举值不进表，进了就等于把平台默认固化成显式值', () => {
    /**
     * 读取指定外观键的合法枚举值列表。
     * @param key 外观键名
     */
    const valuesOf = (key: string) =>
      SPECS.find((spec) => spec.key === key)?.values ?? []
    expect(valuesOf('borderSide')).not.toContain('all')
    expect(valuesOf('cornerStyle')).not.toContain('halo')
    expect(valuesOf('titleAlign')).not.toContain('center')
  })
})

/** 校验外观键名判定函数行为。 */
describe('键名判定', () => {
  /** 校验清单内全部键均通过判定。 */
  it('认清单里的每个键', () => {
    for (const spec of SPECS) expect(isChromeKey(spec.key)).toBe(true)
  })

  /** 校验清单外键均被拒绝。 */
  it('不认清单外的键，拼错一个字母就当场判假', () => {
    expect(isChromeKey('borderPulze')).toBe(false)
    expect(isChromeKey('__cardStyle')).toBe(false)
    expect(isChromeKey('')).toBe(false)
  })

  /** 校验通过判定后的键可用于索引外观对象。 */
  it('判定为真之后可以直接当键用', () => {
    const bag: CardChrome = {}
    const raw = 'radius'
    if (isChromeKey(raw)) {
      const key: ChromeKey = raw
      bag[key] = 4
    }
    expect(bag).toEqual({ radius: 4 })
  })
})

/** 校验读数字体目录与字体族解析契约。 */
describe('读数字体目录', () => {
  /** 校验字体目录标识唯一且均提供展示标签。 */
  it('持久化 id 唯一，目录同时提供属性面板标签与渲染字体族', () => {
    const ids = DASHBOARD_DIGIT_FONT_OPTIONS.map((option) => option.value)

    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(['harmony', 'ds-digital'])
    expect(DASHBOARD_DIGIT_FONT_OPTIONS.every((option) => option.label)).toBe(
      true,
    )
  })

  /** 校验合法字体标识解析结果与非法输入回退行为。 */
  it('合法 id 解析为字体族，未知与脏值交回平台缺省', () => {
    expect(dashboardDigitFontFamily('harmony')).toBe(
      'var(--font-family-harmony)',
    )
    expect(dashboardDigitFontFamily('ds-digital')).toBe(
      'var(--font-family-ds-digital)',
    )
    expect(dashboardDigitFontFamily('missing')).toBeUndefined()
    expect(dashboardDigitFontFamily({})).toBeUndefined()
  })
})
