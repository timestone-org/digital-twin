/**
 * @fileoverview 验证值规则表的规整过滤、声明顺序求值匹配以及规则配置字段结构契约。
 */
import { describe, expect, it } from 'vitest'

import {
  evaluateValueRules,
  normalizeValueRules,
  valueRulesField,
} from '../../../src/shared/valueRules'

/**
 * 规整原始规则列表并针对给定读数执行求值。
 * @param value 待评估读数
 * @param rows 原始规则配置行
 */
function hitOf(
  value: unknown,
  rows: unknown[],
): ReturnType<typeof evaluateValueRules> {
  return evaluateValueRules(value, normalizeValueRules(rows))
}

/** 验证规则表规整与非法行过滤逻辑。 */
describe('规整这道门', () => {
  /** 验证未知运算符的规则行被丢弃。 */
  it('认不出的运算符整行丢掉——留着它会掉进区间分支按 outside 误判', () => {
    expect(normalizeValueRules([{ op: 'nope', value: 1 }])).toEqual([])
  })

  /** 验证阈值非法或缺失的规则行被丢弃。 */
  it('阈值不是数的整行丢掉', () => {
    expect(normalizeValueRules([{ op: 'gt', value: '不是数' }])).toEqual([])
    expect(normalizeValueRules([{ op: 'gt' }])).toEqual([])
  })

  /** 验证字符串形式的数字阈值可正常解析。 */
  it('带引号的数字收得下——规则表是手填与 JSON 粘贴的地方', () => {
    expect(normalizeValueRules([{ op: 'gt', value: '80' }])[0]?.value).toBe(80)
  })

  /** 验证最小有效规则行补全后的默认值。 */
  it('一行的缺省：预警、无色、无文案、不闪', () => {
    expect(normalizeValueRules([{ op: 'gte', value: 0 }])[0]).toEqual({
      op: 'gte',
      value: 0,
      value2: null,
      level: 'warning',
      color: '',
      label: '',
      blink: false,
    })
  })

  /** 验证非法严重度回退为预警级别。 */
  it('严重度只认白名单，认不出的回落预警', () => {
    expect(
      normalizeValueRules([{ op: 'gt', value: 1, level: 'fatal' }])[0]?.level,
    ).toBe('warning')
  })

  /** 验证规则颜色与文案自动去除首尾空白。 */
  it('颜色与文案两头空白都去掉', () => {
    const rule = normalizeValueRules([
      { op: 'gt', value: 1, color: ' var(--state-info) ', label: ' 偏高 ' },
    ])[0]

    expect(rule?.color).toBe('var(--state-info)')
    expect(rule?.label).toBe('偏高')
  })

  /** 验证非数组输入返回空数组而不抛异常。 */
  it('不是数组的原值给空表，不抛', () => {
    expect(normalizeValueRules(undefined)).toEqual([])
    expect(normalizeValueRules('[]')).toEqual([])
  })
})

/** 验证值规则按声明顺序命中首条匹配项。 */
describe('声明序取首个命中', () => {
  const water = [
    { op: 'gt', value: 55, level: 'danger', color: 'var(--state-danger)' },
    { op: 'gt', value: 45, level: 'warning', color: 'var(--state-warning)' },
    { op: 'lt', value: 30, level: 'info', color: 'var(--accent-primary)' },
    { op: 'between', value: 30, value2: 45, level: 'normal', color: '' },
  ]

  /** 验证同时满足多条规则时命中靠前的规则。 */
  it('两档都超时命中最严重的那一条——高危必须排在预警之前', () => {
    expect(hitOf(60, water)?.level).toBe('danger')
  })

  /** 验证仅满足单条规则时返回对应规则结果。 */
  it('只超一档时命中那一档', () => {
    expect(hitOf(50, water)?.color).toBe('var(--state-warning)')
  })

  /** 验证区间内规则可正常命中并返回语义色。 */
  it('区间档也算命中，正常也是一档结论', () => {
    const hit = hitOf(35, water)

    expect(hit?.level).toBe('normal')
    expect(hit?.color).toBe('var(--state-success)')
  })

  /** 验证规则未填颜色时回退对应严重度语义色。 */
  it('颜色留空时回落该严重度的语义色', () => {
    expect(hitOf(20, [{ op: 'lt', value: 30, level: 'info' }])?.color).toBe(
      'var(--state-info)',
    )
  })

  /** 验证区间规则缺少上界时不命中。 */
  it('区间档缺上界一律判不中：拿单值当区间比会让「10 到 20 报警」变成「≥10 就报警」', () => {
    expect(
      hitOf(15, [{ op: 'between', value: 10, level: 'danger' }]),
    ).toBeNull()
  })

  /** 验证区间外规则在上下界外侧均命中且区间内不命中。 */
  it('区间外那一档两头都算', () => {
    const outside = [{ op: 'outside', value: 10, value2: 20, level: 'danger' }]

    expect(hitOf(5, outside)?.level).toBe('danger')
    expect(hitOf(25, outside)?.level).toBe('danger')
    expect(hitOf(15, outside)).toBeNull()
  })

  /** 验证等于运算符匹配离散数值状态。 */
  it('等于那一档给工单状态这类离散值用', () => {
    const states = [
      {
        op: 'eq',
        value: 0,
        level: 'normal',
        color: 'var(--state-warning)',
        label: '待执行',
      },
      {
        op: 'eq',
        value: 1,
        level: 'normal',
        color: 'var(--state-info)',
        label: '执行中',
      },
    ]

    expect(hitOf(1, states)?.label).toBe('执行中')
    expect(hitOf(2, states)).toBeNull()
  })

  /** 验证缺失值与非有效数字不命中任何规则。 */
  it('缺值与非数一律不命中：凭空一个绿色等于宣布「一切正常」', () => {
    const rules = [{ op: 'lt', value: 100, level: 'normal' }]

    expect(hitOf(undefined, rules)).toBeNull()
    expect(hitOf('80', rules)).toBeNull()
    expect(hitOf(Number.NaN, rules)).toBeNull()
  })

  /** 验证空规则表求值返回 null。 */
  it('一条规则都没有时给 null，不给兜底色', () => {
    expect(evaluateValueRules(80, [])).toBeNull()
  })

  /** 验证命中文案与闪烁标志随规则透传。 */
  it('闪烁与文案跟着命中的那一条走', () => {
    const hit = hitOf(99, [{ op: 'gt', value: 90, label: '超限', blink: true }])

    expect(hit).toEqual({
      level: 'warning',
      color: 'var(--state-warning)',
      label: '超限',
      blink: true,
    })
  })
})

/** 验证值规则配置字段生成器返回值结构。 */
describe('配置字段', () => {
  const field = valueRulesField()

  /** 验证默认生成字段的键名、标签、类型与提示语。 */
  it('缺省的键、标签与说明', () => {
    expect(field.key).toBe('rules')
    expect(field.label).toBe('值规则')
    expect(field.type).toBe('array')
    expect(field.help).toContain('高危规则放前面')
  })

  /** 验证自定义字段键名、标签与提示语生效。 */
  it('键与标签可以改，同一块上摆两张表时用得着', () => {
    const other = valueRulesField('subRules', '副读数规则', '判副读数')

    expect(other.key).toBe('subRules')
    expect(other.label).toBe('副读数规则')
    expect(other.help).toBe('判副读数')
  })

  /** 验证规则行包含默认为空的颜色字段。 */
  it('行里有颜色——这正是不复用 shared/thresholds 那张表的理由', () => {
    const color = field.itemSchema?.find((item) => item.key === 'color')

    expect(color?.type).toBe('color')
    expect(color?.default).toBe('')
  })

  /** 验证规则行包含固定的七个子字段。 */
  it('七个子字段一个不多一个不少', () => {
    expect(field.itemSchema?.map((item) => item.key)).toEqual([
      'op',
      'value',
      'value2',
      'level',
      'color',
      'label',
      'blink',
    ])
  })

  /** 验证上界字段仅在区间相关运算符下显示。 */
  it('上界只在区间两档露面，其余档摆出来就是个不生效的输入框', () => {
    const upper = field.itemSchema?.find((item) => item.key === 'value2')

    expect(upper?.when).toEqual({ key: 'op', in: ['between', 'outside'] })
  })

  /** 验证行标题键与空数组默认值配置。 */
  it('行名取文案，缺省是空表', () => {
    expect(field.itemLabelKey).toBe('label')
    expect(field.default).toEqual([])
  })
})
