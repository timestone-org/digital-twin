/** @fileoverview 校验卡片外观字段表与键清单的一致性、控件描述规则、条目遍历、模块级过滤与组级禁用判定。 */
import type { CardChrome } from '@dt/contracts'
import { CHROME_KEYS, isChromeKey } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  CARD_COMMON_FIELDS,
  CARD_FIELD_GROUPS,
  TITLE_PAD_DEFAULT,
  TITLE_PAD_LABELS,
  cardGroupDisabledReason,
  chromeEntries,
  visibleCardFields,
  type CardField,
  type CardFieldContext,
} from '@/features/dashboard/cardStyleFields'

// 全部通用与分组卡片外观字段
const ALL_FIELDS: CardField[] = [
  ...CARD_COMMON_FIELDS,
  ...CARD_FIELD_GROUPS.flatMap((group) => group.fields),
]

/** 字段表与外观键清单一致性测试。 */
describe('字段表与键清单', () => {
  /** 验证每个字段键均在外观键清单中登记。 */
  it('每个字段的键都登记在清单里', () => {
    const stray = ALL_FIELDS.map((field) => field.key).filter(
      (key) => !isChromeKey(key),
    )

    expect(stray, `字段表写了清单外的键：${stray.join(', ')}`).toEqual([])
  })

  /** 验证外观键清单中的每个键均存在且仅存在一条字段定义。 */
  it('清单里的每个键都有且只有一条字段', () => {
    const keys = ALL_FIELDS.map((field) => field.key)
    const missing = CHROME_KEYS.map((spec) => spec.key).filter(
      (key) => !keys.includes(key),
    )

    expect(missing, `清单登记了但面板配不出来：${missing.join(', ')}`).toEqual(
      [],
    )
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证分组标识与显示文案均不重复。 */
  it('分组 id 与文案都不重复', () => {
    const ids = CARD_FIELD_GROUPS.map((group) => group.id)
    const labels = CARD_FIELD_GROUPS.map((group) => group.label)

    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(labels).size).toBe(labels.length)
  })
})

/** 字段控件描述规则测试。 */
describe('控件描述', () => {
  /** 验证每个枚举字段包含选项表且首项为空字符串默认项。 */
  it('每个枚举字段都有选项，且首项是删键用的空串', () => {
    const enums = ALL_FIELDS.filter((field) => field.kind === 'enum')

    expect(enums.length).toBeGreaterThan(0)
    for (const field of enums) {
      expect(field.options?.length, field.label).toBeGreaterThan(1)
      expect(field.options?.[0]?.value, field.label).toBe('')
    }
  })

  /** 验证非枚举字段不携带选项表。 */
  it('非枚举字段不带选项表', () => {
    for (const field of ALL_FIELDS) {
      if (field.kind !== 'enum')
        expect(field.options, field.label).toBeUndefined()
    }
  })

  /** 验证边框样式选项覆盖约定的全部边框档位。 */
  it('边框样式的选项从渲染侧目录推导，不是面板另抄一份', () => {
    const field = ALL_FIELDS.find((item) => item.key === 'borderStyle')

    expect(field?.options?.map((option) => option.value)).toEqual([
      '',
      'solid',
      'glow',
      'double',
      'dashed',
      'bracket',
      'cut',
      'breathe',
      'glass',
      'none',
    ])
  })

  /** 验证数值字段上下限满足最小值小于最大值。 */
  it('数值字段的取值域上下限不倒挂', () => {
    for (const field of ALL_FIELDS) {
      const { min, max } = field.range ?? {}
      if (min !== undefined && max !== undefined) {
        expect(min, field.label).toBeLessThan(max)
      }
    }
  })

  /** 验证默认开启的开关字段集合。 */
  it('默认开的开关只有四角辉光与显示标题', () => {
    const on = ALL_FIELDS.filter((field) => field.defaultOn === true)

    expect(on.map((field) => field.key)).toEqual(['corners', 'showTitle'])
  })

  /** 验证标题内边距默认值与标签数量一致。 */
  it('标题内边距的三格与平台现值一一对应', () => {
    expect(TITLE_PAD_DEFAULT).toEqual([8, 12, 6])
    expect(TITLE_PAD_LABELS.length).toBe(TITLE_PAD_DEFAULT.length)
  })
})

/** 外观对象条目遍历测试。 */
describe('遍历 chrome 袋子', () => {
  /** 验证未登记在外观键清单中的未知键被过滤。 */
  it('没登记进清单的野键被过滤', () => {
    const bag = { radius: 8, hack: 'boom', __proto: 1 } as CardChrome

    expect(chromeEntries(bag)).toEqual([['radius', 8]])
  })

  /** 验证显式为 undefined 的键予以保留。 */
  it('值为 undefined 的显式键保留——「平台默认」的删键语义靠它', () => {
    expect(chromeEntries({ bg: undefined })).toEqual([['bg', undefined]])
  })

  /** 验证布尔假值与数值零均原样保留。 */
  it('false 与 0 都是合法取值，原样过', () => {
    expect(chromeEntries({ corners: false, cornerOffset: 0 })).toEqual([
      ['corners', false],
      ['cornerOffset', 0],
    ])
  })

  /** 验证空外观对象返回空条目列表。 */
  it('空袋子给空表', () => {
    expect(chromeEntries({})).toEqual([])
  })
})

/**
 * 构造模块级字段适配测试上下文。
 * @param over 需要覆盖的上下文属性
 */
function contextOf(over: Partial<CardFieldContext> = {}): CardFieldContext {
  return {
    chrome: 'card',
    unsupportedKeys: new Set<string>(),
    effective: {},
    ...over,
  }
}

// 四角装饰分组字段列表
const CORNER_GROUP_FIELDS =
  CARD_FIELD_GROUPS.find((group) => group.id === 'corner')?.fields ?? []

/** 模块级字段过滤测试。 */
describe('模块级字段过滤', () => {
  /** 验证未传模块上下文时不过滤任何字段。 */
  it('大屏级面板（不传 context）一个字段都不滤', () => {
    expect(visibleCardFields(CARD_COMMON_FIELDS, undefined)).toBe(
      CARD_COMMON_FIELDS,
    )
  })

  /** 验证模块声明不支持的外观键被隐藏。 */
  it('清单声明不消费的键被隐藏，其余照常', () => {
    const keys = visibleCardFields(
      CARD_COMMON_FIELDS,
      contextOf({ unsupportedKeys: new Set(['showTitle', 'titleColor']) }),
    ).map((field) => field.key)

    expect(keys).not.toContain('showTitle')
    expect(keys).not.toContain('titleColor')
    expect(keys).toContain('radius')
  })

  /** 验证裸渲染模式隐藏卡片框专属字段并保留边框样式字段。 */
  it('裸渲染壳隐藏只挂卡片框的四个键', () => {
    const all = [
      ...CARD_COMMON_FIELDS,
      ...CARD_FIELD_GROUPS.flatMap((group) => group.fields),
    ]
    const keys = visibleCardFields(all, contextOf({ chrome: 'bare' })).map(
      (field) => field.key,
    )

    for (const hidden of ['bg', 'backdropBlur', 'hoverLift', 'hoverGlow']) {
      expect(keys, hidden).not.toContain(hidden)
    }
    expect(keys).toContain('borderStyle')
  })

  /** 验证卡片壳模式保留框类外观字段。 */
  it('套框壳不隐藏框类键', () => {
    const keys = visibleCardFields(CARD_COMMON_FIELDS, contextOf()).map(
      (field) => field.key,
    )

    expect(keys).toContain('bg')
  })

  /** 验证无边框模式下仅保留边框样式入口字段。 */
  it('无边框时无论大屏级还是模块级都隐藏描边子项，保留边框样式入口', () => {
    const borderFields =
      CARD_FIELD_GROUPS.find((group) => group.id === 'border')?.fields ?? []

    expect(
      visibleCardFields(borderFields, undefined, 'none').map(
        (field) => field.key,
      ),
    ).toEqual(['borderStyle'])
    expect(
      visibleCardFields(
        borderFields,
        contextOf({ effective: { borderStyle: 'none' } }),
      ).map((field) => field.key),
    ).toEqual(['borderStyle'])
    expect(
      visibleCardFields(borderFields, undefined, 'solid').map(
        (field) => field.key,
      ),
    ).toContain('border')
  })
})

/** 分组级禁用判定测试。 */
describe('组级禁用判定', () => {
  /** 验证裸渲染未配置边框样式时禁用四角分组。 */
  it('裸渲染没配边框样式时四角组给「先选边框」的原因', () => {
    expect(
      cardGroupDisabledReason('corner', contextOf({ chrome: 'bare' })),
    ).toContain('需先选择边框样式')
  })

  /** 验证裸渲染显式选择无边框时同样禁用四角分组。 */
  it('裸渲染显式选了「无边框」同样按没配边框处理', () => {
    expect(
      cardGroupDisabledReason(
        'corner',
        contextOf({ chrome: 'bare', effective: { borderStyle: 'none' } }),
      ),
    ).toContain('需先选择边框样式')
  })

  /** 验证裸渲染配置边框样式后允许编辑四角分组。 */
  it('裸渲染配了边框样式后四角组放行', () => {
    expect(
      cardGroupDisabledReason(
        'corner',
        contextOf({ chrome: 'bare', effective: { borderStyle: 'glow' } }),
      ),
    ).toBeNull()
  })

  /** 验证四角开关关闭时禁用四角分组。 */
  it('有效 corners=false 时四角组被开关关掉', () => {
    expect(
      cardGroupDisabledReason(
        'corner',
        contextOf({ effective: { corners: false } }),
      ),
    ).toContain('四角辉光')
  })

  /** 验证角标类边框样式下关闭四角开关不禁用四角分组。 */
  it.each(['bracket', 'cut'])(
    '边框样式是 %s 档时 corners=false 不禁四角组',
    (style) => {
      expect(
        cardGroupDisabledReason(
          'corner',
          contextOf({ effective: { corners: false, borderStyle: style } }),
        ),
      ).toBeNull()
    },
  )

  /** 验证模块不支持四角开关时不联动禁用四角分组。 */
  it('corners 开关自己被壳声明不消费时不做联动禁用', () => {
    expect(
      cardGroupDisabledReason(
        'corner',
        contextOf({
          unsupportedKeys: new Set(['corners']),
          effective: { corners: false },
        }),
      ),
    ).toBeNull()
  })

  /** 验证显示标题开关关闭时禁用标题分组。 */
  it('有效 showTitle=false 时标题条组被开关关掉', () => {
    expect(
      cardGroupDisabledReason(
        'title',
        contextOf({ effective: { showTitle: false } }),
      ),
    ).toContain('显示标题')
  })

  /** 验证模块不支持显示标题开关时不联动禁用标题分组。 */
  it('showTitle 自己在不消费清单里时标题条组不受它锁', () => {
    expect(
      cardGroupDisabledReason(
        'title',
        contextOf({
          unsupportedKeys: new Set(['showTitle']),
          effective: { showTitle: false },
        }),
      ),
    ).toBeNull()
  })

  /** 验证相关开关开启时两组可用且其他分组始终可用。 */
  it('开关都开着时两组都放行，其余组永远放行', () => {
    const open = contextOf({ effective: { corners: true, showTitle: true } })

    expect(cardGroupDisabledReason('corner', open)).toBeNull()
    expect(cardGroupDisabledReason('title', open)).toBeNull()
    for (const id of ['border', 'text', 'fx']) {
      expect(cardGroupDisabledReason(id, open), id).toBeNull()
    }
  })

  /** 验证四角分组包含预期的全部字段键。 */
  it('四角组的判定覆盖了组里每一个键，防止组划分漂移', () => {
    expect(CORNER_GROUP_FIELDS.map((field) => field.key)).toEqual([
      'cornerStyle',
      'cornerSize',
      'cornerGlow',
      'cornerOpacity',
      'cornerOffset',
    ])
  })
})
